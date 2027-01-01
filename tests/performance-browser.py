"""Exercise Performance navigation with a synthetic Auth0 session and fixture database responses."""
from datetime import datetime, timezone, timedelta
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

output = Path(os.environ.get("SCREENSHOT_DIR", "/tmp/performance-screenshots"))
output.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as work, socket.socket() as port_socket:
    port_socket.bind(("127.0.0.1", 0))
    port = port_socket.getsockname()[1]
    port_socket.close()
    origin = f"http://127.0.0.1:{port}"
    mode = Path(work) / "mode"
    mode.write_text("complete")
    env = dict(PATH=os.environ["PATH"], HOME=work, AUTH0_DOMAIN="tenant.invalid", AUTH0_CLIENT_ID="synthetic",
               AUTH0_SECRET="ab"*32, AUTH0_CLIENT_SECRET="synthetic", APP_BASE_URL="https://dashboard.invalid",
               AUTH0_ALLOWED_SUB="synthetic-owner", STUNNA_ENABLED="true", STUNNA_LOCAL_CHECKIN="true", GARMIN_MCP_ENABLED="true", NEXT_TELEMETRY_DISABLED="1",
               UPSTASH_REDIS_KV_REST_API_URL="https://redis.invalid", UPSTASH_REDIS_KV_REST_API_TOKEN="synthetic",
               DASHBOARD_FIXTURE_MODE=str(mode), DATABASE_URL="postgresql://localhost/synthetic")
    server = subprocess.Popen(["node", "--require", "./tests/fixtures/dashboard-provider.cjs", "--require", "./tests/fixtures/performance-pg.cjs",
                               "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(port)], env=env)
    try:
        for retry in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ["CHROMIUM_BIN"], args=["--no-sandbox"])
            page = browser.new_page(viewport={"width":402, "height":874})
            page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
            def visit(url):
                response = page.goto(url)
                assert response.ok and "no-store" in response.headers["cache-control"]
            for subject in ["synthetic-owner"]:
                cookie = subprocess.check_output(["node", "--input-type=module", "-e", """
import {generateSessionCookie} from '@auth0/nextjs-auth0/testing';
const now=Math.floor(Date.now()/1000);
console.log(await generateSessionCookie({user:{sub:process.argv[1]},tokenSet:{accessToken:'synthetic',expiresAt:now+3600},internal:{sid:'fixture',createdAt:now}},{secret:process.env.AUTH0_SECRET}));
""", subject], env=env, text=True).strip()
                page.context.add_cookies([{"name":"__session","value":cookie,"url":origin}])
            page.set_default_timeout(8000)
            def link(title):
                destination = page.get_by_role("link",name=title,exact=True)
                url = destination.evaluate("a=>a.href")
                destination.click()
                page.wait_for_url(url)
            def shot(name):
                page.evaluate("document.fonts.ready")
                overflow=page.evaluate("document.documentElement.scrollWidth-innerWidth")
                assert overflow==0,(name,width,overflow)
                assert page.evaluate("""Array.from(document.querySelectorAll('figure text')).every(t=>{
                  const rect=t.getBoundingClientRect(),box=t.ownerSVGElement.getBoundingClientRect()
                  return rect.left>=box.left-1 && rect.right<=box.right+1
                })""")
                if name in ("closed", "expanded", "selected"):
                    bounds = picker.evaluate("""button => {
                      const outer = button.parentElement.getBoundingClientRect()
                      const trigger = button.getBoundingClientRect()
                      const icon = button.querySelector('svg').getBoundingClientRect()
                      const menu = button.nextElementSibling
                      const panel = menu.getBoundingClientRect()
                      return [Math.abs(icon.top + icon.height/2 - trigger.top - trigger.height/2),
                              icon.right < trigger.right && icon.left > trigger.left,
                              Math.abs(trigger.width - outer.width), menu.hidden,
                              Math.abs(panel.top - trigger.bottom), Math.abs(panel.width - trigger.width),
                              menu.hidden || panel.bottom <= outer.bottom]
                    }""")
                    assert bounds[0] <= 1 and bounds[1] and bounds[2] <= 2, bounds
                    assert bounds[3] == (name == "closed") and bounds[6], bounds
                    if name != "closed":
                        assert bounds[4] <= 1 and bounds[5] <= 1, bounds
                if width == 402 and name in ("blocks","progress","expanded","incline","strength","body","running","cycling","rowing"):
                    page.screenshot(path=output/f"{name}-{width}.png",full_page=True)
                print(width,name,overflow,flush=True)
            def chart(title,count):
                target=page.get_by_role("img",name=title,exact=False)
                target.wait_for()
                assert target.locator("circle").count()==count
                assert target.locator("polyline").count()==int(count>1)
                assert target.locator("text").count()>=5
            def choose(name):
                page.locator("button[aria-controls=exercise-list]").click()
                page.get_by_role("searchbox").fill(name.lower())
                link(name)
            for width in ([402] if os.getenv("PRIMARY_MOBILE_ONLY") else [402,390,375]):
                page.set_viewport_size({"width":width,"height":874})
                visit(origin+"/app")
                page.get_by_role("navigation",name="Training calendar").wait_for()
                shot("training")
                visit(origin)
                page.get_by_role("heading",name="Health dashboard").wait_for()
                shot("health")
                link("Performance")
                page.get_by_role("link",name="Strength",exact=True).wait_for()
                shot("landing")
                if width == 402:
                    assert not page.get_by_text("Coming later").count()
                    page.get_by_role("link",name="Current training block").click()
                    page.get_by_text("Build strength",exact=True).wait_for()
                    page.get_by_text("Week 3 of 5",exact=True).wait_for()
                    shot("blocks")
                    def expand(title, expected):
                        summary=page.locator("summary").filter(has_text=title)
                        summary.focus()
                        summary.press("Enter")
                        page.get_by_text(expected,exact=False).first.wait_for()
                        assert page.get_by_text("Build strength",exact=True).is_visible()
                    expand("Performance Progress","Estimated 1RM")
                    expand("Cardiovascular","Running · Estimated 5K")
                    expand("Body composition","Waist circumference")
                    assert "faster" in page.locator("article").filter(has_text="Running · Estimated 5K").first.inner_text()
                    page.get_by_text("Waist circumference",exact=True).wait_for()
                    shot("progress")
                    expand("Training Execution","1 upcoming")
                    expand("Weekly Assessments","Reviewed week")
                    expand("Block Assessment","First review")
                    expand("Previous Training Blocks","Previous phase")
                    page.get_by_role("link",name="Previous phase").click()
                    page.get_by_text("Prior objectives").wait_for()
                    page.locator("summary").filter(has_text="Performance Progress").click()
                    page.get_by_text("Estimated 1RM",exact=False).first.wait_for()
                    assert "251.3 lb" not in page.locator("main").inner_text()
                    page.locator("summary").filter(has_text="Block Assessment").click()
                    page.get_by_text("Completed review").wait_for()
                    link("Performance")
                    link("Cardiovascular")
                    chart("Estimated 5K",5)
                    menu=page.locator("select")
                    assert menu.locator("option").count()==5
                    assert not page.locator("details").first.evaluate("el=>el.open")
                    assert page.locator('figure').inner_text().count(':')>=3
                    shot("running")
                    menu.select_option(label="Estimated 10K")
                    link("Current block")
                    chart("Estimated 10K",4)
                    link("All history")
                    chart("Estimated 10K",6)
                    link("Four weeks")
                    link("Cycling")
                    chart("60-second power",5)
                    shot("cycling")
                    menu.select_option(label="Estimated FTP")
                    assert page.locator('figure').count()==0
                    link("Rowing")
                    chart("500m split",5)
                    shot("rowing")
                    menu.select_option(label="Estimated 2K")
                    assert page.locator('figure').count()==0
                    link("Performance")
                link("Strength")
                picker=page.locator("button[aria-controls=exercise-list]")
                picker.wait_for()
                page.wait_for_load_state("networkidle")
                shot("closed")
                picker.click()
                search=page.get_by_role("searchbox")
                search.wait_for()
                assert page.locator("#exercise-list a").all_text_contents() == [
                    "Bench Press", "Incline Bench Press", "Back Squat", "Front Squat", "Romanian Deadlift",
                    "Standing Overhead Press", "Barbell Row"]
                shot("expanded")
                assert search.evaluate("el=>el===document.activeElement")
                search.press("Escape")
                assert picker.evaluate("el=>el===document.activeElement")
                picker.press("Enter")
                search.wait_for()
                search.fill("bench")
                assert page.locator("#exercise-list a").all_text_contents() == ["Bench Press", "Incline Bench Press"]
                if width == 402:
                    link("Incline Bench Press")
                    chart("Estimated 1RM",7)
                    assert picker.inner_text().strip() == "Incline Bench Press"
                    shot("incline")
                    picker.click()
                    search.wait_for()
                link("Bench Press")
                chart("Estimated 1RM",7)
                page.wait_for_load_state("networkidle")
                assert picker.inner_text().strip() == "Bench Press"
                picker.click()
                search.wait_for()
                page.locator('#exercise-list a[aria-current="page"] svg').wait_for()
                shot("selected")
                search.press("Escape")
                first=(datetime.now(timezone.utc)-timedelta(days=27)).strftime("%b %d").replace(" 0"," ")
                assert page.locator("figure text").all_text_contents()[4].startswith(first)
                assert page.locator("figure").count()==1
                assert page.get_by_text("251.3 lb",exact=True).first.is_visible()
                history=page.locator("details")
                assert not history.evaluate("el=>el.open")
                page.get_by_text("7 of 7 exposures eligible",exact=False).wait_for()
                shot("strength")
                history.locator("summary").click()
                assert page.get_by_text("Set 2",exact=False).first.is_visible()
                assert page.get_by_text("Set reserve or lifting RPE scale unavailable").is_visible()
                shot("history")
                link("Dumbbells · Per hand")
                chart("External load",1)
                assert page.locator("figure").count()==1
                shot("sparse")
                link("Barbell · Total load")
                link("Current block")
                chart("Estimated 1RM",5)
                link("All history")
                chart("Estimated 1RM",10)
                link("Performance")
                link("Strength")
                chart("Estimated 1RM",10)
                choose("Back Squat")
                chart("Estimated 1RM",55)
                choose("Standing Overhead Press")
                chart("Estimated 1RM",10)
                choose("Barbell Row")
                chart("Estimated 1RM",10)
                choose("Romanian Deadlift")
                chart("External load",10)
                choose("Front Squat")
                page.get_by_text("No comparable numeric results.",exact=False).wait_for()
                page.locator("summary").click()
                assert page.get_by_text("Source mentions another date",exact=False).is_visible()
                link("Performance")
                link("Body composition")
                link("Four weeks")
                chart("Bodyweight in lb",6)
                chart("Waist circumference in inches",6)
                assert not page.locator("details[open]").count()
                assert page.get_by_text("184.0 lb",exact=True).is_visible()
                assert page.get_by_text("33.6 in",exact=True).is_visible()
                assert page.get_by_text("Prior baseline",exact=True).count()==2
                shot("body")
                page.locator("summary").first.click()
                assert page.get_by_text("Recorded",exact=False).first.is_visible()
                mode.write_text("empty")
                page.reload()
                page.get_by_text("Last recorded",exact=False).first.wait_for()
                shot("empty")
                page.get_by_role("navigation",name="Time range").get_by_text("All history").click()
                chart("Bodyweight in lb",2)
                mode.write_text("no-block")
                visit(origin+"/app/performance")
                link("Previous Training Blocks")
                page.get_by_role("link",name="Previous phase").wait_for()
                visit(origin+"/app/performance?view=body&range=all")
                assert not page.get_by_role("region", name="Body check-in").count()
                link("Current block")
                page.get_by_text("No current strategic block.",exact=False).wait_for()
                assert not page.locator("figure").count()
                mode.write_text("complete")
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=20)
