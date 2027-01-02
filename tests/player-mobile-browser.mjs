// Run from the repository root with CHROMIUM_BIN pointing to a local Chromium
// headless-shell binary. Optional SCREENSHOT_DIR retains synthetic evidence.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, readdir, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsx"))("esbuild");
const binary = process.env.CHROMIUM_BIN;
assert.ok(binary, "CHROMIUM_BIN must point to a local Chromium headless-shell binary");
const work = await mkdtemp(join(tmpdir(), "stunna-layout-"));
// Give the fixture a normal browser origin for relative training API reads.
const server = createServer(async (request, response) => {
  const assets = { "/": ["index.html", "text/html"], "/player.js": ["player.js", "text/javascript"], "/player.css": ["player.css", "text/css"] };
  const asset = assets[new URL(request.url,"http://localhost").pathname];
  if (!asset) return response.writeHead(404).end();
  try {
    const content = await readFile(join(work, asset[0]));
    response.writeHead(200, { "content-type": asset[1] }).end(content);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
let closeBrowser;
const deadline = setTimeout(() => {
  browser?.kill();
  console.error("Chromium layout test timed out");
  process.exitCode = 1;
}, 180000);
try {
  await build({
    entryPoints: ["tests/fixtures/player-mobile-browser.tsx"],
    bundle: true, outfile: join(work, "player.js"), loader: { ".module.css": "local-css" },
  });
  const page = join(work, "index.html");
  const media=process.env.STUNNA_BUILD_MEDIA??".next/static/media";
  const font=(await readdir(media)).find(n=>n.includes("-s.p.") && n.endsWith(".woff2"));
  assert.ok(font,"Build the application first to load its preloaded Latin Geist font");
  const geist=(await readFile(join(media,font))).toString("base64");
  await writeFile(page, `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>:where(main:has([data-workout-overview])) :where(a,button,ol,ul,dl,dd){color:inherit;text-decoration:inherit;margin:0;padding:0;border:0}</style>
    <link href="player.css" rel="stylesheet">
    <style>@font-face{font-family:Geist;src:url(data:font/woff2;base64,${geist})}*{box-sizing:border-box}body{margin:0;font:16px Geist,sans-serif}
    h3,h4,p{margin:0}button,input,select,textarea{font:inherit}fieldset{min-width:0;margin-inline:0}</style>
    <div id="root"></div><script src="player.js"></script></html>`);
  browser = spawn(binary, [
    "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--no-proxy-server",
    "--disable-background-networking", "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0", `--user-data-dir=${join(work, "profile")}`,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  // Use the same isolated profile and loopback CDP transport on Windows and Linux.
  // Current Chrome requires a non-default profile for remote debugging.
  const endpoint = await new Promise((resolve, reject) => {
    let output = "";
    browser.stderr.setEncoding("utf8").on("data", data => {
      output += data;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) resolve(match[1]);
    });
    browser.once("error", reject);
    browser.once("exit", code => reject(Error(`Chromium exited before CDP startup (${code})`)));
  });
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let seq = 0;
  let buffer = "";
  const pending = new Map();
  browser.on("exit", (code) => {
    for (const { reject } of pending.values()) reject(Error(`Chromium exited (${code})`));
    pending.clear();
  });
  browser.on("error", (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  });
  const receive = (data) => {
    buffer += data;
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(Error(message.error.message));
      else request.resolve(message.result);
    }
  };
  socket.addEventListener("message", event => receive(event.data + "\0"));
  const disconnected = () => {
    for (const { reject } of pending.values()) reject(Error("Chromium DevTools connection closed"));
    pending.clear();
  };
  socket.addEventListener("error", disconnected);
  socket.addEventListener("close", disconnected);
  function send(method, params = {}, sessionId) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const message = JSON.stringify({ id, method, params, sessionId });
      socket.send(message);
    });
  }
  closeBrowser = async () => {
    await send("Browser.close").catch(() => {});
    socket.close();
  };
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });

  function inspectLayout() {
    const tables = ['running','rowing'].map(name=>[...document.querySelectorAll('table[aria-label="Prescribed '+name+'"]')].at(-1)).filter(Boolean);
    if (tables.length !== 2 || document.querySelectorAll('table[aria-label="Prescribed cycling"]').length !== 2) return null;
    for(const table of tables) table.closest("details").open=true;
    if(tables.some(t=>!t.style.fontSize))return null;
    const errors = [];
    let measured = 0;
    function textRects(cell) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const rects = [];
      for (let node; (node = walker.nextNode());) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      }
      return rects;
    }
    for (const [index, table] of tables.entries()) {
      const expected = [
        ["Time", table.querySelector("tbody td:nth-child(2)").textContent.includes(" ")?"Segment":"Seg.", "Speed(mph)", "Incline"],
        ["Time", "Seg.", "Distance", "SPM", "Split /500m"],
        ["Time", "Segment", "Output", "RPM", "Resistance"],
        ["Time", "Segment", "Output", "RPM", "Resistance"],
      ][index];
      const header = [...table.rows[0].cells].map(cell => cell.textContent);
      if (JSON.stringify(header) !== JSON.stringify(expected)) errors.push(`table ${index} wrong headings`);
      for (const row of table.rows) {
        const cells = [...row.children];
        if (cells.length !== expected.length) errors.push(`table ${index} wrong cell count`);
        const boxes = cells.map(textRects);
        for (const [i, cell] of cells.entries()) {
          const box = cell.getBoundingClientRect();
          if (cell.tagName === "TH" && !cell.querySelector("small") && !cell.textContent.includes(" ") && boxes[i].length !== 1)
            errors.push(`heading wraps: ${cell.textContent}`);
          if (i === 1 && /^R\d+$/.test(cell.textContent) && boxes[i].length !== 1)
            errors.push(`recovery label wraps: ${cell.textContent}`);
          for (const rect of boxes[i]) {
            measured++;
            if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5)
              errors.push(`text outside cell: ${cell.textContent}`);
            for (const next of boxes[i + 1] ?? []) {
              if (rect.right > next.left + 0.5 && next.right > rect.left + 0.5 &&
                  rect.bottom > next.top + 0.5 && next.bottom > rect.top + 0.5)
                errors.push(`adjacent text overlaps: ${row.textContent}`);
            }
          }
        }
      }
      const player = table.closest("article");
      const notes = player.querySelectorAll("textarea");
      if (notes.length !== 1 || notes[0].getBoundingClientRect().top <= table.getBoundingClientRect().bottom ||
          !player.textContent.includes("Workout Notes") || player.querySelector('button[aria-controls]')) errors.push("standalone cardio controls incorrect");
      if (table.querySelector("button:not([popovertarget])")) errors.push("cardio table exposes progress controls");
    }
    if (!["59:00–01:00:30", "5.4–5.6", "0.5–2.5%"].every(value => tables[0].textContent.includes(value)))
      errors.push("run clock or targets lost");
    const speedHeader = tables[0].rows[0].cells[2];
    const speedHeaderLines = textRects(speedHeader);
    const speeds = [...tables[0].rows].slice(1).map(row => row.children[2].textContent);
    if (speedHeaderLines.length !== 2 || speedHeaderLines[1].top <= speedHeaderLines[0].top ||
        !speeds.includes("5.4–5.6") || speeds.some(value => value.includes("mph")))
      errors.push("mph belongs on a second header line only");
    const rowCells = [...tables[1].rows].slice(1).map(row => [...row.children].map(cell => cell.textContent));
    if (JSON.stringify(rowCells.slice(0, 2)) !== JSON.stringify([
      ["—", "W1", "400 m", "20–22", "02:45.5–02:55.5"], ["01:30", "R1", "", "", ""],
    ])) errors.push("rowing targets or recovery time incorrect");
    const completedBike=document.querySelector('table[aria-label="Prescribed cycling"]');
    if (!["120–160", "75–90", "12–18"].every(value => completedBike.textContent.includes(value)) ||
        !completedBike.closest("article").textContent.includes("Finalized · read only"))
      errors.push("bike targets or finalized status missing");
    if (!completedBike.closest("article").querySelector('[aria-label="Device source results"]'))
      errors.push("completed cardio device-evidence panel missing");
    if (!document.querySelector('[data-completion-probe="strength"] button'))
      errors.push("strength completion player missing");
    const strength = document.querySelector('[data-completion-probe="strength"]');
    const warmups = strength.querySelector('[aria-label="Prescribed warm-ups"]');
    const sets = strength.querySelector('[aria-label="Strength sets"]');
    if (!warmups || !sets) return { width: innerWidth, measured, errors: [...errors, "strength warm-ups missing"] };
    warmups.querySelectorAll("details").forEach(d => d.open = true);
    const warmBox = warmups.getBoundingClientRect(), setBox = sets.getBoundingClientRect();
    if (Math.abs(warmBox.width - setBox.width) > 1 || warmBox.bottom > setBox.top)
      errors.push("warm-ups are not full-width above sets");
    if (warmups.querySelector('button,input,[role="row"]') || warmups.closest('[aria-label="Strength sets"]'))
      errors.push("warm-ups contain set controls or rows");
    if (warmups.querySelectorAll("li").length !== 2 || !warmups.textContent.includes("03:00") ||
        !warmups.textContent.includes("1 set · 8 reps · 5 lb")) errors.push("warm-up order, duration or strength dose lost");
    if (sets.querySelectorAll('button[aria-label^="Log Set"]').length !== 2 ||
        [...sets.querySelectorAll("button")].filter(button => button.textContent === "Edit").length !== 2)
      errors.push("working set actions changed");
    for (const paragraph of warmups.querySelectorAll("p")) {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          measured += rects.length;
          if (rects.length !== 1) errors.push(`warm-up word broken: ${word[0]}`);
          if (rects.some(rect => rect.left < warmBox.left || rect.right > warmBox.right)) errors.push("warm-up text overflow");
        }
      }
    }
    if (document.documentElement.scrollWidth !== innerWidth) errors.push("horizontal overflow");
    return { width: innerWidth, nestedWidth: Math.round(tables[0].getBoundingClientRect().width),
      warmupWidth: Math.round(warmBox.width), measured, errors };
  }
  async function inspectCompletionFlow() {
    const errors = [];
    const article = document.querySelector('[data-completion-probe="strength"]');
    if (!article) return { errors: ["completion article missing"] };
    const click = (label) => {
      const button = [...article.querySelectorAll("button")].find(item => item.textContent.trim() === label);
      if (!button || button.disabled) { errors.push(`button unavailable: ${label}`); return false; }
      button.click();
      return true;
    };
    async function waitForText(value) {
      for (let attempt=0; attempt<100 && !article.textContent.includes(value); attempt++)
        await new Promise(resolve=>setTimeout(resolve,30))
    }
    const effort = article.querySelector("select[required]");
    effort.value="0";
    effort.dispatchEvent(new Event("change",{bubbles:true}));
    if (!click("Complete Workout")) return { errors };
    await waitForText("Recorded strength sets:");
    if (!article.textContent.includes("Recorded strength sets: 0 of 2") ||
        !article.textContent.includes("Unrecorded: 2") ||
        !article.textContent.includes("Synthetic saved overall notes"))
      errors.push("confirmation missing strength counts or saved notes");
    if (!click("Confirm Complete Workout")) return { errors };
    await waitForText("Retry completion / verify");
    if (!article.textContent.includes("Completion unconfirmed") ||
        !article.textContent.includes("Retry completion / verify"))
      errors.push("ambiguous response lacks retry/verification");
    if (!click("Retry completion / verify")) return { errors };
    await waitForText("Completed — workout saved");
    if (!article.textContent.includes("Completed — workout saved") ||
        article.querySelector('[aria-label="Device source results"]') ||
        article.querySelector("button")?.textContent === "Complete Workout")
      errors.push("completed strength status is not truthful");
    const fields = [...article.querySelectorAll("fieldset")];
    if (!fields.length || fields.some(field => !field.disabled))
      errors.push("completed strength inputs are not read-only");
    const probe = globalThis.__issue34CompletionProbe;
    if (probe.attempts !== 2 || probe.keys.length !== 2 || probe.keys[0] !== probe.keys[1])
      errors.push("ambiguous retry changed idempotency identity");
    if (document.documentElement.scrollWidth !== innerWidth)
      errors.push("completion panel causes horizontal overflow");
    return { errors, attempts: probe.attempts, idempotent: probe.keys[0] === probe.keys[1] };
  }
  const widths=process.env.PRIMARY_MOBILE_ONLY ? [402] : [402,390,375];
  for (const width of widths) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 1700, deviceScaleFactor: 1, mobile: true }, sessionId);
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
    let evidence;
    for (let retry = 0; retry < 40 && !evidence; retry++) {
      await delay(75);
      const { result } = await send("Runtime.evaluate", { expression: `(${inspectLayout})()`, returnByValue: true }, sessionId);
      evidence = result.value;
    }
    assert.ok(evidence && evidence.measured > 70, "actual text rectangles were not measured");
    assert.equal(evidence.width, width);
    assert.ok(evidence.nestedWidth >= width - 74 && evidence.nestedWidth <= width);
    assert.deepEqual(evidence.errors, []);
    const { result: completionResult } = await send("Runtime.evaluate", {
      expression: `(${inspectCompletionFlow})()`, awaitPromise: true, returnByValue: true,
    }, sessionId);
    const completion = completionResult.value;
    assert.ok(completion, "completion UI was not exercised");
    assert.deepEqual(completion.errors, []);
    assert.equal(completion.attempts, 2);
    assert.equal(completion.idempotent, true);
    if (process.env.SCREENSHOT_DIR) {
      await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
      const { cssContentSize } = await send("Page.getLayoutMetrics", {}, sessionId);
      const { data } = await send("Page.captureScreenshot", {
        format: "png", captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height: cssContentSize.height, scale: 1 },
      }, sessionId);
      await writeFile(join(process.env.SCREENSHOT_DIR, `stunna-cardio-${width}.png`), Buffer.from(data, "base64"));
    }
    console.log(JSON.stringify(evidence));
    let fullTime;
    for (const mode of ["both","cadence-only","targetless"]) {
      await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?cycling="+mode+"&status=finalized"},sessionId);
      await until("document.querySelector('tbody tr:last-child') && document.fonts.check('16px Geist')");
      await evaluate("document.querySelectorAll('details:has(table)').forEach(card=>card.open=true)");
      await until("document.querySelectorAll('table')[1].style.fontSize!==''");
      const dimensions=await evaluate(`Array.from(document.querySelectorAll('table'), table=>({
        headers:Array.from(table.tHead.rows[0].cells,c=>c.firstChild.textContent),
        time:table.tHead.rows[0].cells[0].offsetWidth,
        overflow:table.parentElement.scrollWidth-table.parentElement.clientWidth
      }))`);
      assert.ok(dimensions.every(d=>d.overflow===0));
      if(mode!=="both"){
        const expected=mode==="targetless"?["Time","Seg."]:["Time","Seg.","RPM"];
        assert.ok(dimensions.every(d=>JSON.stringify(d.headers)===JSON.stringify(expected)));
        assert.ok(dimensions[1].time>fullTime);
        if(process.env.SCREENSHOT_DIR){
          const shot=await send("Page.captureScreenshot",{format:"png"},sessionId);
          await writeFile(join(process.env.SCREENSHOT_DIR,mode+"-"+width+".png"),Buffer.from(shot.data,"base64"));
        }
      } else fullTime=dimensions[1].time;
      console.log(JSON.stringify({width,mode,main:dimensions[1]}));
    }
    for (const status of ["active","finalized"]) {
      for (const mode of ["neither","rpm","res","both"]){
        await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?cycling="+mode+"&status="+status},sessionId);
        await until("document.querySelector('tbody tr:last-child') && document.fonts.check('16px Geist')");
        const phaseSelector="Array.from(document.querySelectorAll('details')).filter(el=>el.querySelector(':scope > div > table'))"
        const sections=await evaluate(phaseSelector+".map(el=>[el.open,...Array.from(el.firstElementChild.children,c=>c.textContent.trim())])")
        assert.deepEqual(sections,[[false,"Warm-up","00:00–01:10:00","01:10:00"],[false,"Main Set","01:10:00–01:52:00","42:00"],[false,"Cooldown","01:52:00–01:57:00","05:00"]])
        const cardStyle=await evaluate(phaseSelector+`.map((card,i,cards)=>{
          const header=card.firstElementChild,style=getComputedStyle(card),box=header.getBoundingClientRect()
          return {radius:parseFloat(style.borderTopLeftRadius),border:style.borderTopWidth,height:box.height,
            gap:i?card.getBoundingClientRect().top-cards[i-1].getBoundingClientRect().bottom:0,
            contrast:getComputedStyle(header).backgroundColor!==style.backgroundColor,clock:getComputedStyle(header.children[1]).color}
        })`)
        assert.ok(cardStyle.every((card,i)=>card.radius>=12 && card.border==="1px" && card.height>=44 &&
          (!i || card.gap>=8) && card.contrast && card.clock==="rgb(201, 247, 121)"))
        if(process.env.SCREENSHOT_DIR){
          const shot=await send("Page.captureScreenshot",{format:"png"},sessionId)
          await writeFile(join(process.env.SCREENSHOT_DIR,"cycling-collapsed-"+status+"-"+mode+"-"+width+".png"),Buffer.from(shot.data,"base64"))
        }
        await evaluate(phaseSelector+".forEach(el=>el.firstElementChild.click())")
        await until(phaseSelector+".every(el=>el.open) && document.querySelectorAll('table')[1].style.fontSize!==''")
        assert.ok(await evaluate(phaseSelector+"[1].textContent.includes('"+(mode==="both"?6:12)+" rounds')"))
        const bounds=await evaluate(phaseSelector+".map(el=>{const head=el.firstElementChild,mid=head.children[1].getBoundingClientRect(),box=head.getBoundingClientRect(),scroll=el.querySelector(':scope > div');return [scroll.scrollWidth-scroll.clientWidth,Math.round(mid.left+mid.width/2-box.left-box.width/2),el.querySelectorAll('tbody tr').length]})")
        assert.deepEqual(bounds,[[0,0,3],[0,0,24],[0,0,1]])
        assert.deepEqual(await evaluate("Array.from(document.querySelector('tbody').rows,r=>r.cells[1].textContent)"),["Easy spin","Build","Pickup"])
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('tbody')[1].rows,r=>r.cells[1].textContent).slice(0,4)"),mode==="both"?["H1","R1","M2","R2"]:["W1","R1","W2","R2"])
        assert.equal(await evaluate("document.body.textContent.includes('Segment instructions')"),false)
        const measured=await evaluate(`(()=>{
          const table=document.querySelectorAll('table')[1],cells=[...table.querySelectorAll('td')];
          const bad=cells.filter(c=>{const r=document.createRange();r.selectNodeContents(c);
            const bounds=r.getBoundingClientRect(),box=c.getBoundingClientRect();
            return c.textContent && (r.getClientRects().length!==1 || bounds.right>box.right+.1 || bounds.left<box.left-.1)});
          const headers=[...table.tHead.rows[0].cells];
          const widths=headers.map(h=>h.getBoundingClientRect().width);
          const spare=widths.map((width,i)=>{
            const column=[headers[i],...Array.from(table.tBodies[0].rows,row=>row.cells[i])];
            const minText=Math.max(...column.flatMap(cell=>{
              const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT), widths=[];
              for(let node; (node=walker.nextNode());){
                const range=document.createRange();range.selectNodeContents(node);
                widths.push(...Array.from(range.getClientRects(),rect=>rect.width));
              }
              return widths
            }));
            return +(width-minText).toFixed(1)
          });
          const aligned=cells.every(cell=>{
            const h=headers[cell.cellIndex].getBoundingClientRect(),v=cell.getBoundingClientRect();
            const alignment=cell.cellIndex===0?"left":cell.cellIndex===headers.length-1?"right":"center";
              return Math.abs(h.left-v.left)<0.1 && Math.abs(h.right-v.right)<0.1 &&
                getComputedStyle(cell).textAlign===alignment && getComputedStyle(headers[cell.cellIndex]).textAlign===alignment
          });
          const gap=Math.min(...Array.from(table.tBodies[0].rows,row=>{
            const time=document.createRange(),seg=document.createRange();
            time.selectNodeContents(row.cells[0]);seg.selectNodeContents(row.cells[1]);
            return seg.getBoundingClientRect().left-time.getBoundingClientRect().right
          }));
          const valueGaps=Array.from(table.tBodies[0].rows).flatMap(row=>Array.from(row.cells).slice(1).flatMap((cell,i)=>{
            const previous=row.cells[i]
            if(!previous.textContent || !cell.textContent)return []
            const a=document.createRange(),b=document.createRange()
            a.selectNodeContents(previous);b.selectNodeContents(cell)
            return [b.getBoundingClientRect().left-a.getBoundingClientRect().right]
          }))
          return {minValueGap:Math.min(...valueGaps),finalized:document.body.textContent.includes('Finalized · read only'),widths:widths.map(Math.round),spare,gap:+gap.toFixed(1),aligned,size:getComputedStyle(cells[0]).fontSize,headers:[...table.querySelectorAll('th')].map(c=>c.textContent),
            overflow:document.documentElement.scrollWidth>innerWidth,invalid:bad.length,notes:document.querySelectorAll('textarea').length,
            accordion:!!document.querySelector('button[aria-controls]')};
        })()`);
        assert.deepEqual(measured.headers,["Time","Seg.","Output(W)",...(["rpm","both"].includes(mode)?["RPM"]:[]),...(["res","both"].includes(mode)?["Res.(%)"]:[])]);
        assert.equal(measured.notes,1);assert.equal(measured.invalid,0);assert.equal(measured.overflow,false);assert.equal(measured.accordion,false);
        assert.ok(measured.aligned, "headers and values must share column boundaries");
        assert.equal(measured.finalized, status === "finalized");
        if(mode === "both"){
          assert.ok(measured.spare.slice(0,2).every(space=>space<4), "dense layout keeps leading columns compact");
          assert.ok(measured.minValueGap>=1.4,"visible separation between adjacent values")
          const baselineSize={402:15.3,390:14.8,375:14.2}[width];
          assert.ok(Math.round(parseFloat(measured.size)*10)>=Math.round(baselineSize*10)-1, "preserve dense fixture fitted size "+JSON.stringify(measured));
        } else {
          assert.equal(measured.size,"16px");
          assert.ok(measured.gap>=10, "separate even the longest Time and adjacent segment");
          if(mode==="neither"){
            assert.ok(Math.abs(measured.widths[0]-measured.widths[2])<=4, JSON.stringify(measured));
          } else {
            const total=measured.spare.reduce((sum,n)=>sum+n,0);
            assert.ok(measured.spare.every(n=>n>2 && n<total*0.6), "share four-column surplus beyond cell padding");
          }
        }
        console.log(JSON.stringify({width,mode,status,phaseOverflowPx:bounds.map(b=>b[0]),...measured}));
        if(process.env.SCREENSHOT_DIR){const shot=await send("Page.captureScreenshot",{format:"png"},sessionId);
          await writeFile(join(process.env.SCREENSHOT_DIR,"cycling-"+status+"-"+mode+"-"+width+".png"),Buffer.from(shot.data,"base64"))}
      }
    }
  }
  // Only the primary viewport is part of phase-card acceptance.
  await send("Emulation.setDeviceMetricsOverride",{width:402,height:1200,deviceScaleFactor:1,mobile:true},sessionId)
  const captureOverview=async name=>{
    const {cssContentSize}=await send("Page.getLayoutMetrics",{},sessionId)
    const overflow=await evaluate('document.documentElement.scrollWidth-innerWidth')
    assert.equal(overflow,0)
    assert.ok(await evaluate('[...document.querySelectorAll("[data-workout-overview] article, header, nav, dd, h2")].every(el=>el.scrollWidth<=el.clientWidth+1)'))
    console.log(JSON.stringify({name,width:402,overflow,height:cssContentSize.height}))
    if(process.env.SCREENSHOT_DIR){
      const {data}=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true,
        clip:{x:0,y:0,width:402,height:cssContentSize.height,scale:1}},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,name+"-402.png"),Buffer.from(data,"base64"))
    }
  }
  for(const published of [false,true]){
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?calendar="+Number(published)},sessionId)
    await until("document.querySelectorAll('[data-workout-overview]').length===3 && !document.body.innerText.includes('Loading saved') && document.fonts.check('16px Geist')")
    const cards=await evaluate(`[...document.querySelectorAll('[data-workout-overview]')].map(c=>({
      title:c.querySelector('h2,summary').textContent.split(' · Pending')[0],enabled:!!c.querySelector('button:enabled'),
      objective:c.querySelector('section p,details > p').textContent,body:c.textContent,plan:c.innerText.includes('The Plan')
    }))`)
    assert.deepEqual(cards.map(c=>c.title),['Easy intervals','Upper A','Hip mobility'])
    assert.equal(new Set(cards.map(c=>c.objective)).size,3)
    assert.deepEqual(cards.map(c=>c.enabled),[false,published,false])
    assert.deepEqual(cards.map(c=>c.plan),[false,published,false])
    assert.equal(await evaluate("document.body.innerText.split('Block 7 · Week 2').length"),2)
    assert.equal(await evaluate("document.querySelector('[aria-current=date]').getAttribute('href')"),'/app?date=2026-11-10')
    assert.equal(await evaluate("document.querySelector('[aria-label=\"Next week\"]').getAttribute('href')"),'/app?date=2026-11-17')
    const subtitle=await evaluate(`(()=>{const s=getComputedStyle(document.querySelector('header p'));return [s.fontSize,s.fontWeight,s.color]})()`)
    assert.deepEqual(subtitle,['20px','750','rgb(201, 247, 121)'])
    assert.ok(cards.every(c=>!c.body.includes('B7W2')))
    assert.match(cards[0].body,/Pending approval.*About 25 min.*Based on 2 previous sessions/s)
    assert.ok(!cards[0].body.includes('Detailed prescription pending'))
    assert.ok(cards[2].body.includes('No duration history yet'))
    assert.ok(cards[1].body.includes(published?'50–55 min':'Based on 3 previous sessions'))
    if(published) assert.match(cards[1].body,/Bench press.*Adjustments & alternatives.*Prescription details/s)
    assert.deepEqual(await evaluate("[...document.querySelectorAll('section[aria-label] > h2')].map(e=>e.innerText).filter(x=>['Cardio','Strength','Mobility'].includes(x))"),['Cardio','Strength','Mobility'])
    await captureOverview(published?'published':'weekly')
  }
  for(const suffix of ['','&cancel','']){
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?calendar=0&split"+suffix},sessionId)
    await until("document.querySelector('section[aria-label=Mobility] button:enabled')?.innerText==='View Workout'")
    assert.equal(await evaluate("document.querySelectorAll('section[aria-label=Mobility] article').length"),1)
    assert.equal(await evaluate("document.querySelector('section[aria-label=Strength] button')===null"),true)
    assert.match(await evaluate("document.querySelector('section[aria-label=Strength]').innerText"),suffix?/Cancelled/:/Pending approval/)
  }
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?calendar=1&embedded=1"},sessionId)
  await until("document.querySelectorAll('[data-workout-overview]').length===4")
  assert.equal(await evaluate(`document.querySelector('section[aria-label=Mobility]').innerText.includes('Hip flow') &&
    !document.querySelector('section[aria-label=Strength]').textContent.includes('Hip flow') &&
    document.querySelector('a[href="#overview-strength"]').hash==='#overview-strength'`),true)
  await captureOverview('embedded')
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?calendar=1&timed=1"},sessionId)
  await until("location.search.includes('timed') && document.querySelectorAll('[data-workout-overview]').length===4")
  assert.equal(await evaluate(`(()=>{
    const lift=document.querySelector('section[aria-label=Strength]').textContent
    const groups=document.querySelectorAll('section[aria-label=Mobility]')
    const flow=groups[0].textContent
    return groups.length===1 && !/mobility|Cat cow/i.test(lift) && lift.includes('46–51 min') &&
      lift.includes('Keep control.') && flow.includes('4 min mobility') && flow.includes('4 × 1 minute') &&
      flow.split('Breathe evenly').length===2 && flow.includes('Cat cow') && !!groups[0].querySelector('a[href="#overview-strength"]')
  })()`),true)
  await captureOverview('timed')
  for (const width of [375,390,402,430]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:820,deviceScaleFactor:1,mobile:true},sessionId)
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?calendar=1&recovery=1"},sessionId)
    await until("document.querySelectorAll('[data-workout-overview]').length===3")
    assert.ok(await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='+ Log recovery').getBoundingClientRect().top>=document.querySelector('section[aria-label=Mobility]').getBoundingClientRect().bottom"))
    await click('+ Log recovery')
    await until("!!document.querySelector('select[name=plan]')")
    if(width===390){
      await click('Add FIT recording (optional)')
      await click('Find synced recordings')
      await click('Garmin · Previous day ·')
      await until("document.body.innerText.includes('Use recording date and time')")
      assert.equal(await evaluate("document.querySelector('input[type=date]').value"),'2026-11-10')
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.startsWith('Use recording date')).click()")
      await until("document.querySelector('input[type=date]').value==='2026-11-09' && document.querySelector('input[name=start]').value==='23:55'")
    }
    await click('Cancel')
    await until("!document.querySelector('form')")
    await click('+ Log recovery')
    await until("!!document.querySelector('select[name=plan]')")
    const check=await evaluate(`(()=>{
      const form=document.querySelector('form')
      for(const [key,value] of Object.entries({activity:'Yoga',minutes:'20',effort:'1.5',start:'08:00',title:'Synthetic class'}))
        form.elements.namedItem(key).value=value
      const pending=!form.checkValidity()
      form.elements.namedItem('plan').value='second'
      return [pending,form.checkValidity(),document.documentElement.scrollWidth<=innerWidth,
        Array.from(form.querySelectorAll('input,select,button')).every(x=>x.offsetHeight>=44 && x.getBoundingClientRect().right<=innerWidth)]
    })()`)
    assert.deepEqual(check,[true,true,true,true])
    if(width!==430){
      await click('Add FIT recording (optional)')
      await click('Cancel recording')
      await click('Add FIT recording (optional)')
      if(width===390){
        await click('Find synced recordings')
        await click('Garmin · Synthetic watch ·')
        await until("document.body.innerText.includes('100 bpm')")
        await edit('input[name=start]','08:02')
        await click('Peloton · Synthetic flow ·')
      }else{
        await evaluate(`(()=>{const el=document.querySelector('input[type=file]'), d=new DataTransfer()
          d.items.add(new File(['synthetic'],'synthetic.fit'));el.files=d.files;el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
      }
      await until("document.body.innerText.includes('Save recovery first')")
      if(width===402){
        await click('Find synced recordings')
        await click('Garmin · Synthetic watch ·')
        await until("document.body.innerText.includes('100 bpm')")
        await click('Remove Garmin')
        await until("!document.body.innerText.includes('100 bpm')")
        await click('Garmin · Synthetic watch ·')
      }
      if(width!==375)await until("document.body.innerText.includes('both recordings')")
      assert.deepEqual(await evaluate("[document.querySelector('input[name=start]').value,document.querySelector('input[name=minutes]').value]"),
        [width===390?'08:02':width===402?'08:01':'08:00','20'])
      assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'))
      if(width===402)await captureOverview('fit-confirmation')
    }
    await click('Save recovery')
    await click('Retry save')
    await until("document.body.textContent.includes('Recovery saved')")
    assert.equal(await evaluate("document.querySelector('div[role=status] a').getAttribute('href')"),'/app?date=2026-11-10')
    if(width!==430){
      await click(width===375?'Confirm attachment':'Confirm both recordings')
      await until("document.body.innerText.includes('Recovery saved.')")
      await click('Confirm attachment')
      await until("document.body.innerText.split('Attached').length==="+(width===375?2:3))
    }
    console.log(JSON.stringify({width,recovery:true,replayed:true}))
  }
  await send("Emulation.setDeviceMetricsOverride",{width:402,height:1200,deviceScaleFactor:1,mobile:true},sessionId)
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?phase=run&effort=1"},sessionId)
  await until("document.querySelector('select[required]') && !!document.querySelector('.device-row input')")
  await evaluate("document.querySelector('.device-row input').click()")
  const blocked="Array.from(document.querySelectorAll('button')).filter(b=>b.textContent.startsWith('Complete workout')).map(b=>b.disabled)"
  await until("document.querySelector('.device-row input').checked")
  assert.deepEqual(await evaluate(blocked),[true,true])
  assert.ok(await evaluate("document.body.innerText.includes('Select a Session RPE')"))
  await captureOverview('effort-required')
  await evaluate("(()=>{const s=document.querySelector('select[required]');s.value='0';s.dispatchEvent(new Event('change',{bubbles:true}))})()")
  await until("!document.querySelector('#session-effort-help')")
  assert.deepEqual(await evaluate(blocked),[false,false])
  assert.ok(await evaluate("document.querySelector('.device-row input').checked"))
  await captureOverview('effort-selected')
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?cycling=cues"},sessionId)
  await until("document.querySelectorAll('table').length===3")
  await evaluate("document.querySelectorAll('table').forEach(table=>table.closest('details').firstElementChild.click())")
  await until("document.querySelector('table').style.fontSize!==''")
  assert.ok(await evaluate(`[...document.querySelectorAll('table')].every(table=>table.parentElement.scrollWidth===table.parentElement.clientWidth) &&
    document.querySelectorAll('tbody')[0].rows[0].cells[1].textContent==='Warm-up 1' &&
    !document.querySelector('table').parentElement.parentElement.parentElement.textContent.includes('RPE') &&
    document.querySelectorAll('tbody')[1].rows.length===24`))
  await evaluate("document.querySelector('tbody button').click()")
  assert.ok(await evaluate("document.querySelector(':popover-open').textContent.includes('relaxed shoulders')"))
  await evaluate("document.querySelectorAll('tbody')[1].querySelector('button').click()")
  assert.ok(await evaluate("document.querySelector(':popover-open').textContent.includes('during the final ten seconds')"))
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?cycling=wide"},sessionId)
  await until("document.querySelectorAll('table').length===3")
  await evaluate("document.querySelectorAll('table')[1].closest('details').firstElementChild.click()")
  await until("document.querySelectorAll('table')[1].style.fontSize==='12px'")
  const wide=await evaluate(`(()=>{
    const table=document.querySelectorAll('table')[1],box=table.parentElement
    box.scrollLeft=box.scrollWidth
    return {overflowPx:box.scrollWidth-box.clientWidth,scrolled:box.scrollLeft,viewport:document.documentElement.scrollWidth-innerWidth,
      endVisible:table.rows[1].cells[4].getBoundingClientRect().right<=box.getBoundingClientRect().right+1,
      values:[...table.rows[1].cells].slice(2).map(cell=>cell.textContent)}
  })()`)
  assert.ok(wide.overflowPx>0 && wide.scrolled>0 && wide.endVisible)
  assert.equal(wide.viewport,0)
  assert.deepEqual(wide.values,['123456.789–987654.321','123.456789–234.567891','12.3456789–98.7654321'])
  console.log(JSON.stringify({wideFallback:wide}))
  for(const sport of ["run","row","bike"]) for(const status of ["active","finalized"]){
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?phase="+sport+"&status="+status},sessionId)
    await until("document.querySelectorAll('details:has(table)').length===3 && document.fonts.check('16px Geist')")
    const cards="Array.from(document.querySelectorAll('details:has(table)'))"
    const capture=async state=>{
      if(!process.env.SCREENSHOT_DIR)return
      const {data}=await send("Page.captureScreenshot",{format:"png"},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,[sport,status,state,"402.png"].join("-")),Buffer.from(data,"base64"))
    }
    assert.deepEqual(await evaluate(cards+".map(c=>[c.open,...Array.from(c.firstElementChild.children,x=>x.textContent.trim())])"),
      [[false,"Warm-up","00:00–04:00","04:00"],[false,"Main Set","04:00–15:00","11:00"],[false,"Cooldown","15:00–18:00","03:00"]])
    await capture("closed")
    await evaluate(cards+".forEach(c=>c.firstElementChild.click())")
    await until(cards+".every(c=>c.open && c.querySelector('table').style.fontSize)")
    const layout=await evaluate(cards+`.map(c=>{
      const t=c.querySelector('table'), h=c.firstElementChild, box=h.getBoundingClientRect(), mid=h.children[1].getBoundingClientRect()
      return {headers:Array.from(t.rows[0].cells,x=>x.textContent),segments:Array.from(t.tBodies[0].rows,x=>x.cells[1].textContent),
        overflow:t.parentElement.scrollWidth-t.parentElement.clientWidth,viewport:document.documentElement.scrollWidth-innerWidth,
        centered:Math.abs(mid.left+mid.width/2-box.left-box.width/2)<1, size:parseFloat(getComputedStyle(t).fontSize),
        clean:!t.outerHTML.match(/RPE|Hard effort|Easy recovery|Moderate effort|colspan/i),
        aligned:Array.from(t.tBodies[0].rows).every(r=>r.cells.length===t.rows[0].cells.length &&
          Array.from(r.cells).every((cell,i)=>cell.offsetLeft===t.rows[0].cells[i].offsetLeft && cell.scrollWidth<=cell.clientWidth+1))}
    })`)
    for(const phase of layout){
      assert.ok(phase.centered && phase.clean && phase.aligned && phase.size>=12, JSON.stringify(phase))
      assert.equal(phase.overflow,0);assert.equal(phase.viewport,0)
      assert.deepEqual(phase.headers,layout[0].headers)
    }
    assert.deepEqual(layout.map(p=>p.segments.length),[1,8,1])
    assert.deepEqual(layout[1].segments,sport==='run'?['Hard 1','Recovery 1','Moderate 2','Recovery 2','Hard 3','Recovery 3','Moderate 4','Recovery 4']:['H1','R1','M2','R2','H3','R3','M4','R4'])
    assert.equal(await evaluate("document.body.textContent.includes('Finalized · read only')"),status==="finalized")
    assert.equal(await evaluate("document.querySelectorAll('textarea').length"),1)
    await capture("open")
    await evaluate(cards+"[1].firstElementChild.click()")
    assert.deepEqual(await evaluate(cards+".map(c=>c.open)"),[true,false,true])
    console.log(JSON.stringify({sport,status,width:402,layout}))
  }
  // Measure text, including nested units, rather than the table cell boxes.
  for (const width of [375,390,402,430]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:1200,deviceScaleFactor:1,mobile:true},sessionId)
    for (const query of ["cycling=neither","phase=run&labels=long"]) {
      for (const status of ["active","finalized"]) {
        await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?"+query+"&status="+status},sessionId)
        const cards="Array.from(document.querySelectorAll('details:has(table)'))"
        await until(cards+".length==="+(query.startsWith("cycling")?3:5)+" && document.fonts.check('16px Geist')")
        await evaluate(cards+".forEach(c=>c.open=true)")
        await until(cards+".every(c=>c.querySelector('table').style.fontSize)")
        const gaps=await evaluate(cards+`.map(card=>{
          const t=card.querySelector('table'), box=t.parentElement.getBoundingClientRect()
          const rects=index=>Array.from(t.rows).flatMap(row=>{
            const walker=document.createTreeWalker(row.cells.item(index),NodeFilter.SHOW_TEXT), ranges=[]
            for(let n; (n=walker.nextNode());){
              if(!n.textContent.trim()) continue
              const range=document.createRange()
              range.selectNodeContents(n)
              ranges.push(...range.getClientRects())
            }
            return ranges
          })
          const mid=t.rows[0].cells[1].getBoundingClientRect()
          return {left:Math.min(...rects(0).map(r=>r.left))-box.left,
            right:box.right-Math.max(...rects(2).map(r=>r.right)),
            offset:Math.abs(mid.left+mid.width/2-box.left-box.width/2),
            size:getComputedStyle(t).fontSize,overflow:t.parentElement.scrollWidth-t.parentElement.clientWidth,
            page:document.documentElement.scrollWidth-innerWidth}
        })`)
        for(const g of gaps) {
          const info=JSON.stringify({query,width,status,g})
          assert.ok(g.left>=(width<=380 && query.startsWith("cycling")?3:9) && Math.abs(g.left-g.right)<=2 && g.offset<=2,info)
          assert.ok(g.size==="16px" && !g.overflow && !g.page,info)
        }
        if(process.env.SCREENSHOT_DIR) {
          const {data}=await send("Page.captureScreenshot",{format:"png"},sessionId)
          await writeFile(join(process.env.SCREENSHOT_DIR,`edges-${query.split("=")[0]}-${status}-${width}.png`),Buffer.from(data,"base64"))
        }
      }
    }
  }
  await send("Emulation.setDeviceMetricsOverride",{width:402,height:1200,deviceScaleFactor:1,mobile:true},sessionId)
  // Measure the real pinned rows at the one acceptance viewport. The second
  // Main Set alone constrains the dense case, even while it is collapsed.
  for(const mode of ["simple","dense","long"]) {
    const status=mode==="simple"?"active":"finalized"
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?phase=run&labels="+mode+"&status="+status},sessionId)
    await until("document.querySelectorAll('details:has(table)').length===5 && document.fonts.check('16px Geist')")
    const cards="Array.from(document.querySelectorAll('details:has(table)'))"
    await evaluate(cards+"[1].open=true")
    await until(cards+"[1].querySelector('table').style.fontSize")
    const compact=mode==="dense"
    const first=await evaluate(cards+"[1].querySelector('tbody td:nth-child(2)').textContent")
    assert.equal(first,compact?"W1":"Work 1")
    await evaluate(cards+".forEach(c=>c.open=true)")
    await until(cards+".every(c=>c.querySelector('table').style.fontSize)")
    const phases=await evaluate(cards+`.map(card=>{
      const table=card.querySelector('table'), head=table.rows[0], rows=[...table.tBodies[0].rows]
      const widths=Array.from(head.cells,c=>c.getBoundingClientRect().width)
      const range=document.createRange()
      const fits=rows.every(r=>Array.from(r.cells).every((c,i)=>{
        if(!c.textContent)return true
        range.selectNodeContents(c)
        const rect=range.getBoundingClientRect()
        return range.getClientRects().length===1 && rect.width<=widths[i] && rect.left>=c.getBoundingClientRect().left-0.5 &&
          rect.right<=c.getBoundingClientRect().right+0.5
      }))
      return {widths, fits, headers:Array.from(head.cells,c=>c.textContent),size:parseFloat(getComputedStyle(table).fontSize),
        overflow:table.parentElement.scrollWidth-table.parentElement.clientWidth, viewport:document.documentElement.scrollWidth-innerWidth,
        cues:table.querySelectorAll('button').length,legend:card.querySelector('summary + small')?.textContent||"",
        rows:rows.map(r=>Array.from(r.cells,c=>c.textContent))}
    })`)
    const count=mode==="long"?10:3
    assert.deepEqual(phases.map(p=>p.rows.length),[2,(count-1)*2,1,2,1])
    for(const phase of phases){
      assert.equal(phase.cues,0)
      assert.ok(phase.fits && !phase.overflow && !phase.viewport,JSON.stringify(phase))
      assert.equal(phase.headers[1],compact?"Seg.":"Segment")
      assert.equal(phase.size,16)
    }
    assert.deepEqual(phases[0].rows.map(r=>r.slice(0,2)),[["00:00–02:00","Walk"],["02:00–05:00","Easy jog"]])
    assert.deepEqual(phases[4].rows[0].slice(0,2),[count===10?"36:00–39:00":"15:00–18:00","Walk"])
    assert.equal(phases[1].rows[0][1],first)
    assert.equal(phases[3].rows[0][1],(compact?"W":"Work ")+count)
    assert.equal(phases[3].rows[1][1],(compact?"R":"Recovery ")+count)
    assert.deepEqual(phases[3].rows[0].slice(2),compact?["10.25–11.75","310–340","0.75–12.5%"]:["6–7"])
    for(const i of [1,3])assert.equal(phases[i].legend.includes("W = Work · R = Recovery"),compact)
    if(process.env.SCREENSHOT_DIR){
      const {cssContentSize}=await send("Page.getLayoutMetrics",{},sessionId)
      const {data}=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true,
        clip:{x:0,y:0,width:402,height:cssContentSize.height,scale:1}},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,"running-"+mode+"-402.png"),Buffer.from(data,"base64"))
    }
    console.log(JSON.stringify({mode,status,width:402,phases}))
  }
  async function evaluate(expression) {
    const {result,exceptionDetails}=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},sessionId);
    if(exceptionDetails) throw Error(exceptionDetails.exception?.description??exceptionDetails.text);
    return result.value;
  }
  async function until(expression) {
    for(let i=0;i<100;i++){
      try {if(await evaluate(expression))return}
      catch(error){if(!/Inspected target navigated|Execution context was destroyed|Cannot find context/.test(error.message))throw error}
      await delay(40)
    }
    throw Error("Timed out waiting for "+expression);
  }
  async function click(label){const expression="Array.from(document.querySelectorAll('button')).find(b=>b.checkVisibility() && !b.disabled && b.textContent.trim()==="+JSON.stringify(label)+")";await until("!!("+expression+")");await evaluate("("+expression+").click()")}
  async function edit(selector,value) {
    await evaluate("(()=>{const el=document.querySelector("+JSON.stringify(selector)+");Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,"+JSON.stringify(value)+");el.dispatchEvent(new Event('input',{bubbles:true}));})()");
  }
  async function checkSetButtons(panelId, memberIds) {
    const geometry = await evaluate(`(()=>{
      const panel = document.getElementById(${JSON.stringify(panelId)});
      const last = Array.from(panel.querySelectorAll('fieldset[aria-label^=Set]')).at(-1).getBoundingClientRect();
      const groups = panel.querySelectorAll('[role=group][aria-label$=" working sets"]');
      return Array.from(groups, (group,i)=>{
        const [minus,plus] = group.querySelectorAll('button');
        const a=minus.getBoundingClientRect(), b=plus.getBoundingClientRect();
        const note=document.getElementById('field-'+${JSON.stringify(memberIds)}[i]).getBoundingClientRect();
        const box=group.getBoundingClientRect();
        return {
          under:last.bottom<=a.top, beforeNotes:box.bottom<=note.top,
          left:Math.abs(a.left-note.left)<2 && a.top===b.top && a.right<b.left,
          compact:a.width<=box.width*.28 && b.width<=box.width*.36,
          touch:Math.min(a.height,b.height,a.width,b.width)>=44
        }
      })
    })()`);
    assert.equal(geometry.length,memberIds.length);
    for(const result of geometry) assert.ok(Object.values(result).every(Boolean),JSON.stringify(result));
  }
  async function checkWarmups(names) {
    const root = "document.querySelector('[aria-label=\"Prescribed warm-ups\"]')";
    const parent=root+".querySelector('details')";
    const items=root+".querySelectorAll('details details')";
    assert.deepEqual(await evaluate("Array.from("+items+", d=>d.firstElementChild.textContent)"),names);
    const collapsed=await evaluate(`(()=>{
      const root=${root}, outer=${parent}, lifts=root.nextElementSibling;
      return {
        placement:(root.closest('[aria-label="Workout preview"]')
          ? root.previousElementSibling.querySelector('button')?.textContent.trim()==='Start Workout'
          : root.previousElementSibling.tagName==='HEADER') && lifts.textContent==='Main lifts' &&
          lifts.nextElementSibling.textContent.includes('Sets'),
        readOnly:!root.querySelector('input,button,textarea'),
        closed:!outer.open,
        header:outer.firstElementChild.offsetHeight>=44 && outer.firstElementChild.textContent==='Warm-up',
        typography:getComputedStyle(root.querySelector('h4')).font===getComputedStyle(lifts).font,
        // Chrome can lay out descendants of a closed disclosure without painting them.
        hidden:Array.from(${items}).every(d=>!d.firstElementChild.checkVisibility())
      };
    })()`);
    assert.ok(Object.values(collapsed).every(Boolean), JSON.stringify(collapsed));
    const outerTrigger=parent+".firstElementChild";
    const trigger=items+"[0].firstElementChild";
    await send("Emulation.setTouchEmulationEnabled",{enabled:true},sessionId);
    const point=await evaluate(`(()=>{const el=${outerTrigger};el.scrollIntoView({block:'center'});
      const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]},sessionId);
    await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]},sessionId);
    await until(parent+".open");
    await send("Emulation.setTouchEmulationEnabled",{enabled:false},sessionId);
    await until("Array.from("+items+").every(d=>!d.open && d.firstElementChild.checkVisibility() && d.firstElementChild.offsetHeight>=44 && getComputedStyle(d.firstElementChild).listStyleType==='none')");
    await evaluate(trigger+".focus()");
    await send("Input.dispatchKeyEvent",{type:"keyDown",text:"\r",key:"Enter",code:"Enter",windowsVirtualKeyCode:13},sessionId);
    await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13},sessionId);
    await until(items+"[0].open");
    assert.ok(await evaluate("document.activeElement==="+trigger+" && "+root+".querySelectorAll('details details[open]').length===1 && document.documentElement.scrollWidth===innerWidth"));
    assert.ok(await evaluate(items+"[0].textContent.includes('03:00')"));
    if(names.length>1) {
      await evaluate(items+"[1].firstElementChild.click()");
      await until(items+"[1].open && !"+items+"[0].open");
    }
    await evaluate(outerTrigger+".click()");
    await until("!"+parent+".open && !"+root+".querySelector('details[open]')");
    await evaluate(outerTrigger+".click()");
    await until(parent+".open && !"+root+".querySelector('details details[open]')");
    await evaluate(trigger+".click()");
    await until(items+"[0].open");
    await evaluate(trigger+".click()");
    await until("!"+items+"[0].open");
    await evaluate(outerTrigger+".click()");
    await until("!"+parent+".open");
  }
  const previewRoot="document.querySelector('[aria-label=\"Workout preview\"]')"
  async function viewPlan(){
    await click("View Workout")
    await until("!!"+previewRoot)
    assert.equal(await evaluate(previewRoot+".querySelectorAll('input,textarea,select,fieldset').length"),0)
    assert.doesNotMatch(await evaluate(previewRoot+".textContent"),/Edit|Save Notes|Complete Workout|sets logged|Unrecorded/)
    assert.ok(await evaluate("document.documentElement.scrollWidth===innerWidth"))
  }
  async function previewAndStart(){
    await viewPlan()
    await click("Start Workout")
    await until("document.body.innerText.includes('In progress')")
    const header=await evaluate("document.querySelector('[aria-label=\"Workout player\"] header').textContent")
    assert.match(header,/Pinned revision 1 · In progress · session revision 1/)
    assert.doesNotMatch(header,/Preview|Started/)
  }
  for(const kind of ["run","mobility","conflict"]){
    const flow="preview-"+kind
    const url="http://127.0.0.1:"+server.address().port+"/?flow="+flow
    await send("Emulation.setDeviceMetricsOverride",{width:375,height:820,deviceScaleFactor:1,mobile:true},sessionId)
    await send("Page.navigate",{url},sessionId)
    await viewPlan()
    if(kind==="run") assert.match(await evaluate(previewRoot+".textContent"),/5.4/)
    if(kind==="mobility"){
      assert.match(await evaluate(previewRoot+".textContent"),/Move gently.*Left 1:00.*Right 1:00/s)
      await click("Start Workout")
      await until("document.body.innerText.includes('0 of 2 checks saved')")
      assert.doesNotMatch(await evaluate("document.body.innerText"),/RPE|Load|Reps/)
      await click("○ Left 1:00")
      await until("document.body.innerText.includes('Save unverified')")
      await click("○ Left 1:00")
      await until("document.body.innerText.includes('1 of 2 checks saved')")
      await evaluate("window.__beforeReload=true")
      await send("Page.reload",{},sessionId)
      await until("!window.__beforeReload && document.body?.innerText.includes('1 of 2 checks saved')")
      assert.ok(await evaluate("document.querySelector('button[aria-pressed=true]').textContent.includes('Left 1:00')"))
      await click("○ Right 1:00")
      await until("document.body.innerText.includes('2 of 2 checks saved')")
      await click("✓ Left 1:00")
      await until("document.body.innerText.includes('1 of 2 checks saved')")
      await click("Complete Workout")
      await until("document.body.innerText.includes('Unrecorded: 1')")
      await click("Confirm Complete Workout")
      await until("document.body.innerText.includes('Completed — workout saved')")
      assert.doesNotMatch(await evaluate("document.body.innerText"),/RPE/)
      assert.equal(await evaluate("document.querySelectorAll('button[aria-pressed]').length"),0)
      continue
    }
    if(kind==="conflict"){
      await click("Start Workout")
      await click("Reload workout")
      await until("document.body.innerText.includes('Revised practice')")
      assert.ok(await evaluate("!JSON.parse(sessionStorage.getItem('synthetic-61-preview-conflict')).started"))
      await click("Start Workout")
      await until("document.body.innerText.includes('In progress')")
    }else{
      await click("Back to Overview")
      await until("location.href==="+JSON.stringify(url))
      assert.equal(await evaluate("sessionStorage.getItem('synthetic-61-"+flow+"')"),null)
    }
  }
  const backButtons = "Array.from(document.querySelectorAll('button')).filter(b=>b.textContent.trim()==='Back to Overview')";
  async function checkBottomBack() {
    await until(backButtons+".length===2");
    const geometry = await evaluate(`(()=>{
      const [top,bottom]=${backButtons};
      const player=bottom.closest('section[aria-label="Workout player"]');
      const panel=player.querySelector("#field-overall");
      const face=bottom.querySelector("span");
      const a=panel.getBoundingClientRect(), b=face.getBoundingClientRect();
      return {
        first:player.firstElementChild===top,
        last:player.lastElementChild.contains(bottom),
        separated:bottom.getBoundingClientRect().top>=player.lastElementChild.previousElementSibling.getBoundingClientRect().bottom+8,
        aligned:Math.abs(a.left-b.left)<1 && Math.abs(a.right-b.right)<1,
        slim:b.height===36 && b.height<top.offsetHeight && bottom.offsetHeight>=44,
        sameColor:getComputedStyle(face).backgroundColor===getComputedStyle(top).backgroundColor,
        fits:document.documentElement.scrollWidth<=innerWidth && b.left>=0 && b.right<=innerWidth
      };
    })()`);
    assert.ok(Object.values(geometry).every(Boolean), JSON.stringify(geometry));
  }
  for (const width of [375,390,402,430]) {
    const url="http://127.0.0.1:"+server.address().port+"/?";
    await send("Emulation.setDeviceMetricsOverride",{width,height:820,deviceScaleFactor:1,mobile:true},sessionId);
    await send("Page.navigate",{url:url+"cycling=polish"},sessionId);
    await until("document.querySelectorAll('table').length===3");
    await evaluate("document.querySelectorAll('table').forEach(t=>t.closest('details').open=true)");
    await until("Array.from(document.querySelectorAll('table')).every(t=>t.style.fontSize)");
    const rows=await evaluate(`Array.from(document.querySelectorAll('tbody tr'),r=>({
      segment:r.cells[1].textContent, value:r.cells[2].textContent, height:r.getBoundingClientRect().height,
      fits:r.closest('table').parentElement.scrollWidth<=r.closest('table').parentElement.clientWidth
    }))`);
    assert.ok(rows.every(r=>r.fits && r.height>=44 && Math.abs(r.height-rows[0].height)<1),JSON.stringify(rows));
    assert.deepEqual(rows.slice(-2).map(r=>[r.segment,r.value]),[["Easy","65–85"],["Cooldown","<65"]]);
    await evaluate("document.querySelectorAll('tbody')[2].querySelector('button').click()");
    assert.ok(await evaluate("document.querySelector(':popover-open').textContent.includes('Cooldown below 65 W')"));
    for (const status of ["active","finalized"]) {
      await send("Page.navigate",{url:url+"phase=run&effort=1&status="+status},sessionId);
      await until("document.body?.textContent.includes('"+(status==="active"?"In progress":"Completed — workout saved")+"')");
      await checkBottomBack();
      assert.ok(await evaluate(`(()=>{
        const player=document.querySelector('section[aria-label="Workout player"]');
        const main=player.querySelector('.device-complete');
        return !player.querySelector('h4:not(.device-results h4)') &&
          player.querySelector('h3').getBoundingClientRect().top>=player.querySelector('button').getBoundingClientRect().bottom+10 &&
          (document.body.textContent.includes('Finalized · read only') ? !main :
            main?.disabled && !player.querySelector('.device-results h5'));
      })()`));
    }
    const overview=url+"flow=back-"+width;
    await send("Page.navigate",{url:overview},sessionId);
    await viewPlan()
    await checkWarmups(["Single-arm half-kneeling overhead press"])
    assert.match(await evaluate(previewRoot+".textContent"),/6–8/)
    assert.ok(await evaluate(`(()=>{
      window.scrollTo(0,document.documentElement.scrollHeight)
      const el=Array.from(${previewRoot}.querySelectorAll('button')).find(b=>b.textContent.trim()==='Start Workout')
      const r=el.getBoundingClientRect()
      return r.top>=0 && r.bottom<=innerHeight && r.height>=44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    })()`))
    if(process.env.SCREENSHOT_DIR){
      await evaluate('window.scrollTo(0,0)')
      const shot=await send('Page.captureScreenshot',{format:'png'},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,'preview-'+width+'.png'),Buffer.from(shot.data,'base64'))
    }
    await evaluate("window.__beforeReload=true")
    await send("Page.reload",{},sessionId)
    await until("!window.__beforeReload && !!"+previewRoot)
    assert.equal(await evaluate("sessionStorage.getItem('synthetic-61-back-"+width+"')"),null)
    await click("Back to Overview")
    await until("location.href==="+JSON.stringify(overview))
    await previewAndStart();
    await checkBottomBack();
    await checkWarmups(["Single-arm half-kneeling overhead press"]);
    await checkSetButtons("detail-strength-occurrence",["strength-occurrence"]);
    if(width===375) {
      await edit("#field-overall textarea","Keep this note");
      await evaluate(backButtons+"[1].click()");
      await until("document.body.textContent.includes('Keep my draft')");
      assert.equal(await evaluate("document.querySelector('#field-overall textarea').value"),"Keep this note");
      await click("Keep my draft");
    }
    await evaluate(backButtons+"[1].click()");
    await until("location.href==="+JSON.stringify(overview));
    const saved=await evaluate("JSON.parse(sessionStorage.getItem('synthetic-61-back-"+width+"')).data");
    assert.equal(saved.status,"in_progress");
    if(width===375) assert.equal(saved.notes,"Keep this note");
    await click("Resume Workout");
    await until(backButtons+".length===2");
    await evaluate(backButtons+"[0].click()");
    await until("location.href==="+JSON.stringify(overview));
    console.log(JSON.stringify({width,bottomNavigation:true}));
  }
  for(const width of [...widths,430]) {
    const url="http://127.0.0.1:"+server.address().port+"/?flow="+width;
    await send("Emulation.setDeviceMetricsOverride",{width,height:820,deviceScaleFactor:1,mobile:true},sessionId);
    await send("Page.navigate",{url},sessionId);
    await previewAndStart();
    const headers="document.querySelectorAll('button[aria-controls]')";
    await until(headers+".length===3");
    const row=index=>evaluate(headers+"["+index+"].click()");
    const open=(index,value)=>until(headers+"["+index+"].getAttribute('aria-expanded')==='"+value+"'");
    async function capture(mode) {
      assert.ok(await evaluate("document.documentElement.scrollWidth===innerWidth"));
      const columns=await evaluate("Array.from("+headers+",row=>Array.from(row.children,c=>Math.round(c.getBoundingClientRect().left)))");
      const rpe = await evaluate(`(() => {
        const cell = ${headers}[0].children[2];
        const range = document.createRange();
        range.selectNodeContents(cell);
        const lines = Array.from(range.getClientRects());
        const bounds = cell.getBoundingClientRect();
        return { text: cell.textContent, lines: lines.length,
          fits: lines.every(line => line.left >= bounds.left && line.right <= bounds.right) };
      })()`);
      assert.deepEqual(rpe, { text: "7.5–8.5", lines: 1, fits: true });
      assert.deepEqual(columns[0],columns[1]); assert.deepEqual(columns[1],columns[2]);
      assert.ok(await evaluate("Array.from(document.querySelectorAll('button')).filter(b=>b.checkVisibility()).every(b=>b.offsetHeight>=44 && b.offsetWidth>=44)"));
      if(process.env.SCREENSHOT_DIR){
        await mkdir(process.env.SCREENSHOT_DIR,{recursive:true});
        const {data}=await send("Page.captureScreenshot",{format:"png"},sessionId);
        await writeFile(join(process.env.SCREENSHOT_DIR,"accordion-"+mode+"-"+width+".png"),Buffer.from(data,"base64"))
      }
    }
    await row(0);await open(0,false);await capture("collapsed");
    await row(0);await row(1);await open(1,true);await capture("expanded");
    const fixedPlan="document.getElementById('detail-strength-occurrence').firstElementChild";
    assert.equal(await evaluate(fixedPlan+".firstElementChild.textContent"),"Rest for 2.5 minutes");
    assert.match(await evaluate(fixedPlan+".querySelector('details').textContent"),/Duration · 1.5 minutes/);
    assert.doesNotMatch(await evaluate(fixedPlan+".textContent"),/Prescribed RPE|sets ·/);
    await edit("#field-strength-occurrence textarea","Synthetic exercise note");
    await row(0);await open(0,false);
    await send("Page.navigate",{url},sessionId);await click("Resume Workout");
    await until("document.querySelector('#field-strength-occurrence textarea')?.value==='Synthetic exercise note'");
    await click("Edit");
    await edit("fieldset[aria-label='Set 1'] input","7");
    await edit("#field-overall textarea","Synthetic overall draft");
    await evaluate('(()=>{const s=document.querySelector("select[required]");s.value="7.5";s.dispatchEvent(new Event("change",{bubbles:true}))})()')
    await click("Complete Workout");await click("Confirm Complete Workout");
    await until("document.querySelector('[role=alert]')?.textContent.includes('Single-arm half-kneeling overhead press · set 1')");
    await click("Confirm Complete Workout");
    await until("document.querySelector('[role=alert]')?.textContent.includes('Overall Workout Notes')");
    await click("Keep my draft");await click("Confirm Complete Workout");
    await until("document.body.textContent.includes('Completed — workout saved')");
    await evaluate("window.__beforeReload=true");
    await send("Page.reload",{},sessionId);
    await until("!window.__beforeReload && document.readyState==='complete'");
    await until("document.body.textContent.includes('Completed — workout saved')");
    const state=await evaluate("JSON.parse(sessionStorage.getItem('synthetic-61-"+width+"'))");
    assert.equal(state.data.notes,"Synthetic overall draft");assert.equal(state.data.status,"completed");
    const sets=state.data.entries.filter(e=>e.kind==="strength_set");
    assert.equal(sets.length,1);assert.equal(sets[0].value.reps,7);assert.equal(sets[0].value.load,null);
    assert.equal(Object.keys(state.receipts).length,4);assert.ok(new Set(state.keys).size<state.keys.length);
    assert.ok(await evaluate(headers+"[0].textContent.includes('7.5–8.5') && "+headers+"[0].textContent.includes('✓')"));
    await checkBottomBack();
    await evaluate(backButtons+"[1].click()");
    await until("location.href==="+JSON.stringify(url));
    console.log(JSON.stringify({width,accordion:true,autoSave:true,staleRecovery:true,idempotentRetry:true,finalizedReload:true}))
  }
  for(const width of [...widths,430]) {
    const url="http://127.0.0.1:"+server.address().port+"/?flow=sets-"+width
    await send("Emulation.setDeviceMetricsOverride",{width,height:820,deviceScaleFactor:1,mobile:true},sessionId)
    await send("Page.navigate",{url},sessionId);await previewAndStart()
    const rows="document.querySelectorAll('fieldset[aria-label^=Set]')"
    await until(rows+".length===3")
    assert.equal(await evaluate("document.querySelectorAll('button[aria-controls]').length"),1)
    assert.equal(await evaluate("document.querySelectorAll('#field-strength-occurrence textarea').length"),1)
    const summary=await evaluate("document.querySelector('button[aria-controls]').textContent")
    assert.ok(summary.includes("3 sets") && summary.includes("Varies"))
    const labels=await evaluate("Array.from("+rows+",r=>r.textContent)")
    assert.doesNotMatch(labels.join(""),/Prescribed ·|Rest /)
    const plan="document.getElementById('detail-strength-occurrence').firstElementChild"
    const details=plan+".querySelector('details')"
    assert.equal(await evaluate(details+".open"),false)
    assert.ok(await evaluate(details+".previousElementSibling==="+plan+".firstElementChild"))
    assert.equal(await evaluate(plan+".firstElementChild.innerText"),"Rest · Set 1 · 0 seconds · Set 3 · 1.5 minutes")
    const targets=await evaluate(details+".textContent")
    assert.match(targets,/Set 1 · 12 reps · 0 lb/)
    assert.match(targets,/Set 2 · 10 reps · 15 lb · RPE 6–7/)
    assert.match(targets,/Set 3 · 7–8 reps · 10 kg · RPE 7–8/)
    assert.ok(await evaluate("document.documentElement.scrollWidth===innerWidth && document.fonts.check('16px Geist')"))
    if(process.env.SCREENSHOT_DIR){
      const shot=await send("Page.captureScreenshot",{format:"png"},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,"variable-strength-"+width+".png"),Buffer.from(shot.data,"base64"))
    }
    await evaluate(rows+"[1].querySelector('button[aria-expanded]').click()")
    await until(rows+"[1].querySelector('input')?.value==='10'")
    assert.match(await evaluate(rows+"[1].textContent"),/Reps.*Load.*Actual RPE.*Save.*Cancel/)
    assert.equal(await evaluate(rows+"[1].querySelectorAll('input')[1].value"),"15")
    await edit("fieldset[aria-label='Set 2'] input","9")
    await click("Save")
    await until(rows+"[1].textContent.includes('Logged')")
    await evaluate("window.__beforeReload=true");await send("Page.reload",{},sessionId)
    await until("!window.__beforeReload && "+rows+"[1]?.textContent.includes('Logged')")
    assert.ok(!(await evaluate(rows+"[0].textContent.includes('Logged')")))
    assert.match(await evaluate(rows+"[1].textContent"),/9.*Logged/)
    assert.doesNotMatch(await evaluate(rows+"[1].textContent"),/Prescribed ·/)
    assert.equal(await evaluate(details+".textContent"),targets)
    console.log(JSON.stringify({width,variableSetTargets:true,independentSavedOrdinal:2}))
    // A lost POST response cannot cause two changes. Reload the persisted
    // omission, restore the original variable target, then add a blank row.
    await click("− Set")
    await click("Retry set change")
    await until(rows+".length===2")
    await evaluate("window.__beforeReload=true");await send("Page.reload",{},sessionId)
    await until("!window.__beforeReload && "+rows+".length===2")
    assert.ok(await evaluate("document.body.textContent.includes('1 omitted')"))
    assert.ok(await evaluate("document.querySelector('[aria-label^=\"Remove set\"]').disabled"))
    await checkSetButtons("detail-strength-occurrence",["strength-occurrence"]);
    await click("+ Restore")
    await until(rows+"[2]?.textContent.includes('8')")
    await click("+ Set")
    await until(rows+"[3]?.textContent.includes('Extra set')")
    await checkSetButtons("detail-strength-occurrence",["strength-occurrence"]);
    await evaluate(rows+"[3].querySelector('button[aria-expanded]').click()")
    await until(rows+"[3].querySelector('input')!==null")
    assert.deepEqual(await evaluate("Array.from("+rows+"[3].querySelectorAll('input,select'),e=>e.value)"),["","",""])
    await edit("fieldset[aria-label='Set 4'] input","10")
    await until("document.querySelector('[aria-label^=\"Remove set\"]').disabled")
    assert.equal(await evaluate(rows+"[3].querySelector('input').value"),"10")
    await click("Save")
    await until(rows+"[3].textContent.includes('Logged')")
    await evaluate(rows+"[3].scrollIntoView({block:'center'})")
    // Keep the extra label separate from the save status.
    {
      const index=3
      const spacing=await evaluate(`(()=>{
        const row=${rows}[${index}]
        const label=row.querySelector(':scope > small')
        const status=row.querySelector(':scope > small[role=status]')
        return {label:label.textContent,status:status.textContent,
          gap:status.getBoundingClientRect().top-label.getBoundingClientRect().bottom}
      })()`)
      assert.match(spacing.label,/Extra set/)
      assert.match(spacing.status,/Logged/)
      assert.ok(spacing.gap>=2,JSON.stringify({width,index,spacing}))
    }
    assert.ok(await evaluate("document.querySelector('[aria-label^=\"Remove set\"]').disabled"))
    assert.ok(await evaluate("document.documentElement.scrollWidth===innerWidth"))
    if(process.env.SCREENSHOT_DIR){
      const shot=await send("Page.captureScreenshot",{format:"png"},sessionId)
      await writeFile(join(process.env.SCREENSHOT_DIR,"extra-set-"+width+".png"),Buffer.from(shot.data,"base64"))
    }
    await evaluate('(()=>{const s=document.querySelector("select[required]");s.value="7.5";s.dispatchEvent(new Event("change",{bubbles:true}))})()')
    await click("Complete Workout")
    await until("document.body.textContent.includes('2 of 4')")
    await click("Confirm Complete Workout")
    await until("document.body.textContent.includes('Completed — workout saved')")
    await evaluate("window.__beforeReload=true");await send("Page.reload",{},sessionId)
    await until("!window.__beforeReload && "+rows+"[3]?.textContent.includes('Extra set')")
    assert.equal(await evaluate("document.querySelectorAll('[aria-label^=\"Remove set\"],[aria-label^=\"Add set\"]').length"),0)
    assert.ok(await evaluate("document.body.textContent.includes('3 prescribed · 2 of 4 logged')"))
    assert.doesNotMatch(await evaluate("Array.from("+rows+",r=>r.textContent).join('')"),/Prescribed ·|Rest /)
    assert.equal(await evaluate(details+".textContent"),targets)
  }
  for (const width of [...widths,430]) {
    const url = "http://127.0.0.1:"+server.address().port+"/?flow=sets-pair-"+width;
    await send("Emulation.setDeviceMetricsOverride",{width,height:820,deviceScaleFactor:1,mobile:true},sessionId);
    await send("Page.navigate",{url},sessionId);
    await previewAndStart();
    const button = "document.querySelector('button[aria-controls=detail-strength-occurrence]')";
    const panel = "document.getElementById('detail-strength-occurrence')";
    const sets = panel+".querySelectorAll('fieldset[aria-label^=Set]')";
    const saved = i => sets+"["+i+"]?.textContent.includes('Logged')";
    const reload = async () => {
      await evaluate("window.__beforeReload=true");
      await send("Page.reload",{},sessionId);
      await until("!window.__beforeReload && "+button+"?.textContent.includes('Superset')");
    };
    await until(button+"?.textContent.includes('0 of 5')");
    await checkBottomBack();
    assert.equal(await evaluate("document.querySelectorAll('button[aria-controls]').length"),3);
    assert.match(await evaluate(button+".textContent"),/Press.*Row/);
    assert.ok(await evaluate("Array.from("+sets+").every(r=>r.querySelector('button[aria-expanded]')?.textContent==='Edit')"));
    assert.deepEqual(await evaluate("Array.from("+sets+",r=>r.id)"),[
      "field-strength-occurrence:1","field-row:1","field-strength-occurrence:2","field-row:2","field-strength-occurrence:3"
    ]);
    await checkWarmups(["Press","Press"]);
    await checkSetButtons("detail-strength-occurrence",["strength-occurrence","row"]);
    assert.doesNotMatch(await evaluate(panel+".textContent"),/Warm-up|Practice the movement/);
    assert.match(await evaluate(panel+".textContent"),/Keep wrists stacked.*Pause at the top.*Round 1.*Round 2.*Round 3.*Press.*− Set.*Press · Exercise Notes.*Row.*− Set.*Row · Exercise Notes/);
    assert.doesNotMatch(await evaluate("Array.from("+sets+",r=>r.textContent).join('')"),/Prescribed ·|Rest /);
    assert.deepEqual(await evaluate("Array.from("+panel+".querySelectorAll('details'),d=>d.previousElementSibling.textContent)"),["Rest for 2 minutes","Rest for 1.25 minutes"]);
    assert.match(await evaluate(panel+".textContent"),/Set 2 · 10 reps · 15 lb · RPE 6–7.*Target load · 20 lb/);
    assert.equal(await evaluate(panel+".querySelectorAll('textarea').length"),2);
    assert.ok(await evaluate("document.documentElement.scrollWidth===innerWidth"));
    if (process.env.SCREENSHOT_DIR) {
      const shot = await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true},sessionId);
      await writeFile(join(process.env.SCREENSHOT_DIR,"superset-"+width+".png"),Buffer.from(shot.data,"base64"));
    }
    // Keep a draft on the partner while logging a different occurrence.
    await evaluate(sets+"[1].querySelector('button[aria-expanded]').click()");
    await until(sets+"[1].querySelector('input')?.value==='8'");
    await edit("[id='field-row:1'] input","9");
    const adjust = label => evaluate(panel+".querySelector('[aria-label="+JSON.stringify(label)+"]').click()");
    await adjust("Remove set from Press");
    await click("Retry set change");
    await until(sets+".length===4");
    assert.equal(await evaluate(sets+"[1].querySelector('input').value"),"9");
    await adjust("Add set to Row");
    await until(sets+"[4]?.textContent.includes('Extra set')");
    await adjust("Remove set from Row");
    await until(sets+".length===4");
    await adjust("Restore set to Press");
    await until(sets+".length===5");
    assert.equal(await evaluate(sets+"[1].querySelector('input').value"),"9");
    await evaluate(sets+"[0].querySelector('button[aria-label]').click()");
    await until(saved(0));
    assert.equal(await evaluate(sets+"[1].querySelector('input').value"),"9");
    assert.ok(!await evaluate(saved(1)));
    assert.equal(await evaluate(button+".getAttribute('aria-expanded')"),"true");
    await click("Save");
    await until(saved(1));
    await edit("#field-strength-occurrence textarea","Press note");
    await edit("#field-row textarea","Row note");
    await evaluate(button+".click()");
    await until(button+".getAttribute('aria-expanded')==='false'");
    await reload();
    await until(button+".textContent.includes('2 of 5')");
    assert.ok(await evaluate(saved(0)+" && "+saved(1)+" && !"+saved(2)));
    assert.deepEqual(await evaluate("Array.from("+panel+".querySelectorAll('textarea'),t=>t.value)"),["Press note","Row note"]);
    assert.ok(!await evaluate("document.getElementById('field-second-press:1').textContent.includes('Logged')"));
    for (const i of [2,3,4]) {
      if (i===4) {
        await evaluate(sets+"[4].querySelector('button[aria-expanded]').click()");
        await until(sets+"[4].querySelector('input')!==null");
        await edit("[id='field-strength-occurrence:3'] input","7");
        await click("Save");
      } else {
        await evaluate(sets+"["+i+"].querySelector('button[aria-label]').click()");
      }
      await until(saved(i));
    }
    await until(button+".textContent.includes('5 of 5')");
    await evaluate('(()=>{const s=document.querySelector("select[required]");s.value="7.5";s.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await click("Complete Workout");
    await click("Confirm Complete Workout");
    await until("document.body.textContent.includes('Completed — workout saved')");
    await reload();
    await until("document.body.textContent.includes('Finalized · read only')");
    assert.ok(await evaluate(button+".textContent.includes('5 of 5')"));
    await checkWarmups(["Press","Press"]);
    assert.equal(await evaluate(panel+".querySelectorAll('fieldset[aria-label^=Set] button').length"),0);
    const records = await evaluate("JSON.parse(sessionStorage.getItem('synthetic-61-sets-pair-"+width+"')).data.entries");
    assert.deepEqual(records.filter(r=>r.kind==="strength_set").map(r=>[r.occurrence_id,r.set_ordinal,r.value.reps]),
      [["strength-occurrence",1,12],["row",1,9],["strength-occurrence",2,10],["row",2,8],["strength-occurrence",3,7]]);
    await checkBottomBack();
    console.log(JSON.stringify({width,superset:true,orderedSets:5,partnerDraft:true,partialReload:true,finalized:true}));
  }
} finally {
  server.close();
  clearTimeout(deadline);
  await closeBrowser?.();
  browser?.kill();
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
