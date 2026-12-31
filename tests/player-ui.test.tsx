import { CardioPhaseTable } from "../app/app/cardio-phase-table";
import React from "react";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { create, act, type ReactTestRenderer } from "react-test-renderer";
import { SessionStart } from "../app/app/session-start";
import { PlayerView, WorkoutPlayer, hasCardioExercise } from "../app/app/workout-player";
import {
  loadPlayerResults,
  savePlayerItem,
  proposedReps,
  PlayerError,
  rpeOptions,
  validateStrengthDraft,
  completionSummary,
  completePlayerWorkout,
} from "../lib/training/player-client";
import type { WorkoutSession } from "../lib/training/session";
import type { SessionResults } from "../lib/training/logging-models";
const workout: WorkoutSession = {
  id: "synthetic-session",
  revision: 1,
  status: "in_progress",
  startedAt: "2026-01-01",
  prescriptionRevision: 1,
  snapshot: {
    title: "Synthetic strength",
    kind: "strength",
    purpose: "Fixture",
    overview: null,
    occurrences: [
      {
        id: "exercise-a",
        exercise: 0,
        key: "synthetic-squat",
        type: "exercise",
      },
      { id: "exercise-b", exercise: 1, key: "synthetic-run", type: "exercise" },
    ],
    exercises: [
      {
        key: "synthetic-squat",
        name: "Synthetic squat",
        sets: 2,
        reps: 5,
        repsRange: { min: 8, max: 10 },
        durationSeconds: null,
        target: null,
        restSeconds: 60,
        notes: "Synthetic cue",
      },
      {
        key: "synthetic-run",
        name: "Synthetic run",
        sets: null,
        reps: null,
        durationSeconds: 60,
        target: null,
        restSeconds: null,
        notes: null,
        intervalBlocks: [
          {
            repeat: 2,
            segments: [
              {
                phase: "work",
                modality: "run",
                label: "Run work",
                durationSeconds: 60,
                targets: [],
                rpe: null,
              },
              {
                phase: "recovery",
                modality: "run",
                label: "Recover",
                durationSeconds: 30,
                targets: [],
                rpe: null,
              },
            ],
          },
        ],
      },
    ],
  },
};
const data: SessionResults = {
  sessionId: workout.id,
  sessionRevision: 1,
  status: "in_progress",
  notes: "",
  notesRevision: 0,
  entries: [],
  nextOffset: null,
};
function text(tree: ReactTestRenderer) {
  return JSON.stringify(tree.toJSON());
}

test("strength warm-ups are ordered full-width instructions before intact work sets, with no logging actions", async () => {
  const fixture = structuredClone(workout);
  const label = "Three minutes of gentle movement with controlled repetitions and comfortable motion";
  fixture.snapshot!.exercises[0].warmups = [
    { phase: "warmup", modality: "other", label, durationSeconds: 180, targets: [], rpe: null },
    { phase: "warmup", modality: "strength", label: "Practice the movement", durationSeconds: null,
      targets: [], rpe: null, strength: { sets: 1, reps: 8, durationSeconds: null,
        target: { value: 5, unit: "lb" }, loadBasis: "total" } },
  ];
  const original = structuredClone(fixture);
  let tree!: ReactTestRenderer, writes = 0;
  await act(async () => {
    tree = create(<PlayerView workout={fixture} data={data} busy={false}
      save={async () => { writes++; }} changed={() => {}} />);
  });
  const groups = tree.root.findAll(node => node.props["aria-label"] === "Prescribed warm-ups");
  assert.equal(groups.length, 1);
  const group = groups[0];
  assert.equal(group.props.className, "warmups");
  const items = group.findAllByType("li");
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].findAllByType("p").map(p => p.children.join("")), [label, "03:00"]);
  assert(items[1].findAllByType("p").some(p => p.children.join("").includes("1 set · 8 reps · 5 lb")));
  assert.equal(group.findAllByType("button").length, 0);
  assert.equal(group.findAllByType("input").length, 0);
  assert.equal(group.findAll(node => node.props.className === "strengthRow").length, 0);
  const section = group.parent!;
  const children = section.children.filter(child => typeof child !== "string");
  const columns = section.find(node => node.props.className === "columnLabels");
  assert(children.indexOf(group) > 0 && children.indexOf(group) < children.indexOf(columns));
  const disclosures = group.findAllByType("details");
  assert.equal(disclosures.length, 2);
  assert(disclosures.every(d => !d.props.open));
  assert.equal(disclosures[0].findAllByType("details").at(-1), disclosures[1]);
  assert.equal(group.findByType("h4").children.join(""), "Warm-up");
  assert.equal(disclosures[1].findByType("summary").findByType("span").children.join(""), fixture.snapshot!.exercises[0].name);
  const lifts = section.find(node => node.type === "h4" && node.children.join("") === "Main lifts");
  assert.equal(children.indexOf(lifts), children.indexOf(columns) - 1);
  assert.equal(lifts.props.className, group.findByType("h4").props.className);
  const sets = section.findAll(node => node.props["aria-label"] === "Strength sets")[0];
  const rows = sets.findAll(node => node.props.className === "strengthRow");
  assert.equal(rows.length, 3); // header plus the two real work sets only
  assert.deepEqual(rows[0].findAllByType("span").map(span => span.children.join("")),
    ["Completion", "Set", "Load (lb)", "Reps", "Edit"]);
  assert.equal(sets.findAllByType("button").length, 6); // two Log bubbles, two Edit buttons, two count controls
  assert.equal(writes, 0);
  assert.deepEqual(fixture, original);
  await act(async () => tree.unmount());
});

test("no warm-ups means no instruction block; interval warm-ups remain in cardio rendering once", async () => {
  const fixture = structuredClone(workout);
  let tree!: ReactTestRenderer;
  const render = async () => act(async () => {
    tree = create(<PlayerView workout={fixture} data={data} busy={false}
      save={async () => { throw Error("No writes expected"); }} changed={() => {}} />);
  });
  await render();
  assert.equal(tree.root.findAll(node => node.props["aria-label"] === "Prescribed warm-ups").length, 0);
  await act(async () => tree.unmount());
  fixture.snapshot!.exercises[0].warmups = [{ phase: "warmup", modality: "run", label: "Interval warm-up",
    durationSeconds: 180, targets: [], rpe: null }];
  fixture.snapshot!.exercises[0].intervalBlocks = [{ repeat: 1, segments: [{ phase: "work", modality: "run",
    label: "Run", durationSeconds: 60, targets: [], rpe: null }] }];
  await render();
  assert.equal(tree.root.findAll(node => node.props["aria-label"] === "Prescribed warm-ups").length, 0);
  const first = tree.root.findAll(node => node.props["aria-label"] === "Prescribed cardio")[0];
  assert.equal(first.findAll(node => node.props.role === "cell" && node.children.join("") === "Warm-up").length, 1);
  assert.equal(tree.root.findAll(node => node.props["aria-label"] === "Strength sets").length, 1);
  await act(async () => tree.unmount());
});
test("mobile component hierarchy has unsaved upper-bound proposed reps, native half-step RPE, end-of-exercise and overall notes", async () => {
  let tree!: ReactTestRenderer,
    writes = 0;
  await act(async () => {
    tree = create(
      <PlayerView
        workout={workout}
        data={data}
        busy={false}
        save={async () => {
          writes++;
        }}
        changed={() => {}}
      />,
    );
  });
  const rows = tree.root.findAll((node) => node.type === "div" && node.props.className === "strengthRow");
  const cells = (row: typeof rows[number]) => row.children.map((child) =>
    typeof child === "string" ? child : child.props["aria-label"] ?? child.props.children
  );
  const cardioRows = tree.root.findAll((node) => node.type === "div" && node.props.className === "cardioRow");
  assert.deepEqual(cells(rows[0]), ["Completion", "Set", "Load (lb)", "Reps", "Edit"]);
  assert.deepEqual(cells(cardioRows[0]), ["Time", "Segment"]);
  assert.deepEqual(cardioRows.slice(1).map((row) => row.findAllByType("span")[0].props.children), ["00:00–01:00", "01:00–01:30", "01:30–02:30", "02:30–03:00"]);
  assert.deepEqual(cells(rows[1]).filter((_, i) => i !== 1), ["Log Set 1", "—", 10, "Edit"]);
  assert.equal(tree.root.findAllByType("input").length, 0);
  const edit = (row: number) => rows[row].findAllByType("button").at(-1)!;
  await act(async () => edit(1).props.onClick());
  assert.equal(tree.root.findAllByType("input").length, 2);
  assert.equal(tree.root.findAllByType("input")[0].props.value, "10");
  assert.equal(tree.root.findAllByType("input")[1].props.value, "");
  await act(async () => edit(2).props.onClick());
  assert.equal(tree.root.findAllByType("input").length, 2);
  assert.equal(edit(1).props["aria-expanded"], false);
  assert.equal(edit(2).props["aria-expanded"], true);
  assert.equal(writes, 0);
  assert.doesNotMatch(text(tree), /Proposed/);
  assert.match(text(tree), /Prescribed cardio/);
  const rpe = tree.root
    .findAllByType("select")
    .find((n) =>
      n.findAllByType("option").some((o) => o.props.children === "0.5"),
    )!;
  assert.equal(rpe.props.value, "");
  assert.equal(rpe.findAllByType("option").length, 22);
  const sections = tree.root.findAllByType("section");
  assert.equal(sections.length, 2);
  const headers=sections.map(section=>section.findAllByType("button").find(b=>b.props["aria-controls"])!);
  assert.deepEqual(headers.map(row=>row.props["aria-expanded"]),[true,false]);
  await act(async()=>headers[1].props.onClick());
  assert.deepEqual(headers.map(row=>row.props["aria-expanded"]),[true,true]);
  await act(async()=>headers[1].props.onClick());
  assert.equal(writes,0);
  for (const section of sections)
    assert.match(
      JSON.stringify(
        section.findAllByType("fieldset").at(-1)!.findByType("textarea").parent!
          .props.children[0],
      ),
      /Exercise Notes/,
    );
  assert.equal(tree.root.findAllByType("textarea").length, 3);
  const snapshot = {
    exerciseCount: sections.length,
    setCount: rows.length - 1,
    noteCount: tree.root.findAllByType("textarea").length,
    rpeOptionCount: rpe.findAllByType("option").length,
    proposedReps: tree.root.findAllByType("input")[0].props.value,
    initialLoad: tree.root.findAllByType("input")[1].props.value,
  };
  assert.deepEqual(snapshot, JSON.parse(readFileSync(new URL("./fixtures/player-mobile.snapshot.json", import.meta.url), "utf8")));
  const css = readFileSync(new URL("../app/app/player.module.css", import.meta.url), "utf8");
  assert.match(css, /min-height: 44px/);
  assert.match(css, /48px minmax\(0, 0.8fr\) minmax\(0, 1.4fr\) minmax\(0, 0.65fr\) 44px/);
  await act(async () => tree.root.findAllByType("input")[0].props.onChange({ target: { value: "7" } }));
  await act(async () => tree.root.findAllByType("button").find((n) => n.props.children === "Save")!.props.onClick());
  assert.equal(writes, 1);
  await act(async () => tree.unmount());
});
test("server actual replaces prescription on reload; finalized fields disabled and session views isolated", async () => {
  const saved = {
    ...data,
    status: "completed",
    notes: "Synthetic saved",
    entries: [
      {
        id: "entry",
        item_key: "key",
        kind: "strength_set",
        occurrence_id: "exercise-a",
        set_ordinal: 1,
        revision: 1,
        session_revision: 2,
        value: {
          reps: 3,
          load: { value: 20, unit: "lb", basis: "per_hand" },
          rpe: 7.5,
          source: "user_reported",
        },
        before_value: null,
        actor_sub: "synthetic",
        source: "browser",
        reason: "Fixture",
        recorded_at: "synthetic",
      },
    ],
  } as SessionResults;
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <PlayerView
        workout={workout}
        data={saved}
        busy={false}
        save={async () => {
          throw Error("no write");
        }}
        changed={() => {}}
      />,
    );
  });
  assert.equal(tree.root.findAllByType("input").length, 0);
  assert.match(text(tree), /Logged/);
  assert.match(text(tree), /20/);
  assert.equal(tree.root.findAllByType("fieldset")[0].props.disabled, true);
  assert.match(text(tree), /per hand/);
  assert.equal(
    tree.root.findAllByType("textarea").at(-1)!.props.value,
    "Synthetic saved",
  );
  await act(async () => {
    tree.update(
      <PlayerView
        key="other"
        workout={{ ...workout, id: "other" }}
        data={{ ...data, sessionId: "other" }}
        busy={false}
        save={async () => {}}
        changed={() => {}}
      />,
    );
  });
  assert.equal(tree.root.findAllByType("textarea").at(-1)!.props.value, "");
  await act(async () => tree.unmount());
});
test("conflict preserves changed reps and notes, shows server truth; transient error keeps retry payload", async () => {
  let tree!: ReactTestRenderer,
    keys: unknown[] = [],
    conflict = true;
  const save = async (
    _item: unknown,
    _rev: number,
    pending: { current: unknown },
  ) => {
    pending.current ??= "same-key";
    keys.push(pending.current);
    throw new PlayerError(conflict ? "conflict" : "failed");
  };
  await act(async () => {
    tree = create(
      <PlayerView
        workout={workout}
        data={data}
        busy={false}
        save={save}
        changed={() => {}}
      />,
    );
  });
  const area = tree.root.findAllByType("textarea")[0];
  await act(async () =>
    area.props.onChange({ target: { value: "Unsaved synthetic draft" } }),
  );
  await act(async () =>
    tree.root
      .findAllByType("button")
      .find((n) => n.props.children === "Save Notes")!
      .props.onClick(),
  );
  assert.match(text(tree), /Draft retained/);
  assert.equal(
    tree.root.findAllByType("textarea")[0].props.value,
    "Unsaved synthetic draft",
  );
  conflict = false;
  await act(async () =>
    tree.root
      .findAllByType("button")
      .find((n) => n.props.children === "Save Notes")!
      .props.onClick(),
  );
  assert.equal(keys[0], keys[1]);
  assert.match(text(tree), /retry safely/);
  await act(async () => tree.unmount());
});
test("paged current results load all rows and restart when revisions change", async () => {
  let calls = 0;
  const pages = [
    { ...data, entries: [], nextOffset: 100 },
    { ...data, sessionRevision: 2, entries: [], nextOffset: null },
    { ...data, sessionRevision: 2, entries: [], nextOffset: 100 },
    { ...data, sessionRevision: 2, entries: [], nextOffset: null },
  ];
  const read = await loadPlayerResults(
    async () => Response.json(pages[calls++]),
    workout.id,
  );
  assert.equal(read.sessionRevision, 2);
  assert.equal(calls, 4);
  await assert.rejects(
    loadPlayerResults(
      async () => new Response("{}", { status: 401 }),
      workout.id,
    ),
  );
});
test("successful write requires fresh confirmed read; replay does not manufacture a saved state", async () => {
  let commands: string[] = [],
    failRead = true;
  const fetcher = async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      commands.push(init.body as string);
      return Response.json({ actualSessionId: workout.id, sessionRevision: 2 });
    }
    return failRead
      ? new Response("{}", { status: 503 })
      : Response.json({ ...data, sessionRevision: 2 });
  };
  const command = { idempotencyKey: "synthetic-same-key" };
  await assert.rejects(savePlayerItem(fetcher, workout.id, command));
  failRead = false;
  assert.equal(
    (await savePlayerItem(fetcher, workout.id, command)).sessionRevision,
    2,
  );
  assert.equal(commands[0], commands[1]);
  assert.equal(proposedReps({ reps: null }), null);
  assert.equal(proposedReps({ reps: 5 }), 5);
  assert.equal(rpeOptions.length, 21);
});

test('normal player entry reads saved notes, confirms saves/clear by readback and retains identical retry after a lost confirmation',async()=>{
  const previousFetch=globalThis.fetch
  const previousWindow=globalThis.window
  Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true}}})
  let server={...data},failRead=false,postBodies:string[]=[],tree!:ReactTestRenderer
  globalThis.fetch=(async(_url:unknown,init?:RequestInit)=>{
    if(init?.method==='POST'){
      postBodies.push(String(init.body))
      const command=JSON.parse(String(init.body))
      server={...server,notes:command.item.notes,notesRevision:1,sessionRevision:2}
      return Response.json({actualSessionId:workout.id,sessionRevision:2})
    }
    return failRead?new Response('{}',{status:503}):Response.json(server)
  }) as typeof fetch
  try{
    await act(async()=>{tree=create(<WorkoutPlayer workout={workout} onBack={()=>{}}/> )})
    await act(async()=>tree.root.findAllByType('textarea').at(-1)!.props.onChange({target:{value:'Synthetic workout note'}}))
    failRead=true
    await act(async()=>tree.root.findAllByType('button').filter(n=>n.props.children==='Save Notes').at(-1)!.props.onClick())
    assert.match(text(tree),/Failed/)
    assert.equal(tree.root.findAllByType('textarea').at(-1)!.props.value,'Synthetic workout note')
    failRead=false
    await act(async()=>tree.root.findAllByType('button').filter(n=>n.props.children==='Save Notes').at(-1)!.props.onClick())
    assert.equal(postBodies[0],postBodies[1]);assert.match(text(tree),/Saved/)
    await act(async()=>tree.root.findAllByType('textarea').at(-1)!.props.onChange({target:{value:''}}))
    await act(async()=>tree.root.findAllByType('button').filter(n=>n.props.children==='Save Notes').at(-1)!.props.onClick())
    assert.equal(tree.root.findAllByType('textarea').at(-1)!.props.value,'')
    assert.notEqual(JSON.parse(postBodies[0]).idempotencyKey,JSON.parse(postBodies[2]).idempotencyKey)
    await act(async()=>tree.unmount())
  }finally{globalThis.fetch=previousFetch;Object.assign(globalThis,{window:previousWindow})}
})

test("refresh keeps dirty set and note bases until each editor explicitly resolves the conflict", async () => {
  const entry = {
    id: "synthetic-entry", item_key: "synthetic", occurrence_id: "exercise-a",
    revision: 1, session_revision: 1, before_value: null, actor_sub: "synthetic",
    source: "browser" as const, reason: "Fixture", recorded_at: "synthetic",
  };
  const set = { ...entry, kind: "strength_set", set_ordinal: 1,
    value: { reps: 6, load: null, rpe: null, source: "user_reported" as const } };
  const note = { ...entry, id: "synthetic-note", kind: "exercise_note", set_ordinal: 0,
    value: { notes: "Original exercise note" } };
  const original: SessionResults = { ...data, entries: [set, note], notes: "Original workout note", notesRevision: 1 };
  const refreshed: SessionResults = { ...original, sessionRevision: 4, notes: "New server workout note", notesRevision: 2,
    entries: [
      { ...set, revision: 2, value: { ...set.value, reps: 8, load: { value: 15, unit: "kg", basis: "per_hand" }, rpe: 7.5 } },
      { ...note, revision: 2, value: { notes: "New server exercise note" } },
    ] };
  let tree!: ReactTestRenderer;
  const writes: {item:unknown; revision:number}[] = [];
  const save = async (item: unknown, revision: number) => { writes.push({item,revision}); };
  const view = (current: SessionResults) => <PlayerView workout={workout} data={current} busy={false} save={save} changed={()=>{}} />;
  await act(async () => { tree = create(view(original)); });
  const fields = () => tree.root.findAllByType("fieldset");
  const button = (field:number,label:string) => fields()[field].findAllByType("button").find(node=>node.props.children===label)!;
  await act(async () => { button(0,"Edit").props.onClick(); });
  await act(async () => {
    fields()[0].findAllByType("input")[0].props.onChange({target:{value:"7"}});
    fields()[2].findByType("textarea").props.onChange({target:{value:"Exercise draft"}});
    fields()[4].findByType("textarea").props.onChange({target:{value:"Workout draft"}});
  });
  // A read after another editor's save returns newer versions of all dirty items.
  await act(async () => { tree.update(view(refreshed)); });
  assert.equal(fields()[0].findAllByType("input")[0].props.value,"7");
  assert.equal(fields()[2].findByType("textarea").props.value,"Exercise draft");
  assert.equal(fields()[4].findByType("textarea").props.value,"Workout draft");
  assert.match(text(tree),/15 kg \(per hand\)/);
  assert.match(text(tree),/New server exercise note/);
  assert.match(text(tree),/New server workout note/);
  for (const [field,label] of [[0,"Save"],[2,"Save Notes"],[4,"Save Notes"]] as const) {
    assert.equal(button(field,label).props.disabled,true);
    await act(async () => { button(field,label).props.onClick(); });
  }
  assert.equal(writes.length,0);
  await act(async () => { button(2,"Use server value").props.onClick(); });
  assert.equal(fields()[2].findByType("textarea").props.value,"New server exercise note");
  await act(async () => { button(0,"Keep my draft").props.onClick(); });
  assert.equal(button(4,"Save Notes").props.disabled,true);
  await act(async () => { button(0,"Save").props.onClick(); });
  assert.deepEqual(writes[0],{revision:2,item:{kind:"strength_set",occurrenceId:"exercise-a",setOrdinal:1,
    actual:{reps:7,load:null,rpe:null,source:"user_reported"}}});
  await act(async () => { button(4,"Keep my draft").props.onClick(); });
  await act(async () => { button(4,"Save Notes").props.onClick(); });
  assert.deepEqual(writes[1],{revision:2,item:{kind:"workout_note",notes:"Workout draft"}});
  await act(async () => tree.unmount());
});

test("legacy overall note changes also conflict, while an already-sent command can replay unchanged", async () => {
  const original = { ...data, notes: "Original legacy note" };
  const refreshed = { ...original, notes: "New legacy note", sessionRevision: 2 };
  let tree!: ReactTestRenderer;
  const attempts: unknown[] = [];
  const save = async (item: unknown, revision: number, pending: {current:unknown}) => {
    pending.current ??= {item,revision,idempotencyKey:"synthetic-retry-key"};
    attempts.push(pending.current);
    if(attempts.length===1) throw new PlayerError("failed");
  };
  const view = (current: SessionResults) => <PlayerView workout={workout} data={current} busy={false} save={save} changed={()=>{}} />;
  await act(async () => {tree=create(view(original));});
  const note = () => tree.root.findAllByType("fieldset").at(-1)!;
  const button = (label:string) => note().findAllByType("button").find(node=>node.props.children===label)!;
  await act(async () => note().findByType("textarea").props.onChange({target:{value:"First draft"}}));
  await act(async () => {button("Save Notes").props.onClick();});
  await act(async () => {tree.update(view(refreshed));});
  assert.match(text(tree),/Conflict/);
  assert.equal(note().findByType("textarea").props.value,"First draft");
  await act(async () => {button("Retry previous save").props.onClick();});
  assert.strictEqual(attempts[0],attempts[1]);
  await act(async () => tree.unmount());
});

test("one tap submits verified prescription, retries identical bytes, and checks only after actual readback", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {}, confirm() { return true; } } });
  const planned = structuredClone(workout);
  planned.snapshot!.exercises[0].target = { value: 20, unit: "lb" };
  planned.snapshot!.exercises[0].loadBasis = "per_hand";
  let tree!: ReactTestRenderer;
  const payloads: string[] = [];
  let server = data;
  let exposeActual = false;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      payloads.push(String(init.body));
      const command = JSON.parse(String(init.body));
      server = {
        ...data, sessionRevision: 2, entries: [{
          id: "entry", item_key: "set", occurrence_id: "exercise-a", kind: "strength_set",
          set_ordinal: 1, revision: 1, session_revision: 2, before_value: null,
          actor_sub: "synthetic", source: "browser", reason: "Fixture",
          recorded_at: "synthetic", value: command.item.actual,
        }],
      };
      return Response.json({ actualSessionId: workout.id, sessionRevision: 2 });
    }
    return Response.json(exposeActual ? server : { ...server, entries: [] });
  };
  try {
    await act(async () => { tree = create(<WorkoutPlayer workout={planned} onBack={() => {}} />); });
    const bubble = () => tree.root.findAllByType("button").find(
      (node) => /^(Retry )?Log Set 1$/.test(node.props["aria-label"] ?? ""),
    )!;
    await act(async () => bubble().props.onClick());
    assert.match(text(tree), /Failed/);
    assert.equal(tree.root.findAllByProps({"aria-label":"Logged"}).length,0);
    exposeActual = true;
    await act(async () => bubble().props.onClick());
    assert.equal(payloads.length, 2);
    assert.equal(payloads[0], payloads[1]);
    assert.deepEqual(JSON.parse(payloads[0]).item.actual, {
      reps: 10, load: { value: 20, unit: "lb", basis: "per_hand" }, rpe: null, source: "user_reported",
    });
    assert.equal(tree.root.findAllByProps({"aria-label":"Logged"}).length,1);
  } finally {
    if (tree) await act(async () => tree.unmount());
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { window: previousWindow });
  }
});

test("steady rows retain pinned output and unknown interval durations invalidate later planned clock ranges", async () => {
  const planned = structuredClone(workout);
  const run = planned.snapshot!.exercises[1];
  run.warmups = [{
    phase: "warmup", modality: "run", label: "Warm-up", durationSeconds: 600,
    targets: [{ metric: "pace", unit: "sec/mi", range: { min: 500, max: 600 } }],
    rpe: null,
  }];
  run.intervalBlocks![0].segments[1].durationSeconds = null;
  run.intervalBlocks![0].segments[0].targets = [
    { metric: "speed", unit: "mph", range: { min: 7, max: 8 } },
    { metric: "rowing_split", unit: "sec/500m", range: { min: 95, max: 100 } },
  ];
  const render = (session: WorkoutSession) =>
    <PlayerView workout={session} data={data} busy={false} save={async () => assert.fail("read-only cardio")} changed={() => {}} />;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(render(planned)); });
  const rows = () => tree.root.findAll((node) => node.type === "div" && node.props.className === "cardioRow");
  const time = () => rows().map((row) => {
    const cell = row.children[0];
    return typeof cell === "string" ? cell : cell.props.children;
  });
  assert.deepEqual(time(), ["Time", "00:00–10:00", "10:00–11:00", "", "01:00", ""]);
  assert.match(text(tree), /500–600 sec\/mi/);
  assert.match(text(tree), /7–8/);
  assert.match(text(tree), /Speed \(mph\)/);
  assert.doesNotMatch(text(tree), /sec\/500m/);
  assert.equal(rows().flatMap((row) => row.findAllByType("button")).length, 0);
  const steady = structuredClone(planned);
  steady.snapshot!.kind = "bike";
  steady.snapshot!.occurrences = [{ id: "exercise-b", exercise: 0, key: "synthetic-run", type: "exercise" }];
  steady.snapshot!.exercises = [{ ...steady.snapshot!.exercises[1], intervalBlocks: undefined,
    warmups: undefined, durationSeconds: 360, targets: [
      { metric: "power", unit: "W", range: { min: 140, max: 150 } },
      { metric: "cycling_cadence", unit: "rpm", range: { min: 85, max: 90 } },
    ],
  }];
  await act(async () => tree.update(render(steady)));
  assert.match(text(tree), /00:00–06:00/);
  assert.match(text(tree), /140–150/);
  assert.match(text(tree), /85–90/);
  assert.equal(tree.root.findAllByType("table").length,1);
  await act(async () => tree.unmount());
});

test("steady cycling keeps its bike columns and cross-modality running warmup targets", async () => {
  const planned = structuredClone(workout);
  const snapshot = planned.snapshot!;
  snapshot.kind = "bike";
  snapshot.exercises = [{
    ...snapshot.exercises[1], name: "Steady bike", intervalBlocks: undefined, durationSeconds: 600,
    targets: [
      { metric: "power", unit: "W", range: { min: 120, max: 160 } },
      { metric: "cycling_cadence", unit: "rpm", range: { min: 75, max: 90 } },
    ],
    warmups: [{
      phase: "warmup", modality: "run", label: "Run warm-up", durationSeconds: 120, rpe: null,
      targets: [{ metric: "speed", unit: "mph", range: { min: 4, max: 5 } }],
    }],
  }];
  snapshot.occurrences = [{ ...snapshot.occurrences[1], exercise: 0 }];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<PlayerView workout={planned} data={data} busy={false}
      save={async () => assert.fail("render must not write")} changed={() => {}} />);
  });
  const tables = tree.root.findAllByProps({ role: "table" }).map(table =>
    table.findAllByProps({ role: "row" }).map(row => row.children.map(cell => {
      if (typeof cell === "string") return cell;
      return cell.props.role === "columnheader" ? cell.props["aria-label"] ?? cell.props.children : cell.props.children;
    })));
  assert.deepEqual(tables, [
    [["Time", "Segment", "Speed (mph)"], ["02:00", "Run warm-up", "4–5"]],
    [["Time", "Segment", "Output", "RPM"], ["10:00", "Steady bike", "120–160 W", "75–90"]],
  ]);
  assert.equal(tree.root.findAllByType("textarea").length, 2);
  await act(async () => tree.unmount());
});

test("warmup is read-only, empty proposals require Edit, and Cancel preserves other drafts", async () => {
  const planned = structuredClone(workout);
  const exercise = planned.snapshot!.exercises[0];
  exercise.reps = null;
  exercise.repsRange = undefined;
  exercise.target = { value: 10, unit: "kg" };
  exercise.loadBasis = "unverified";
  exercise.warmups = [{
    phase: "warmup", modality: "strength", label: "Easy practice",
    durationSeconds: null, targets: [], rpe: null,
    strength: { sets: 1, reps: 3, durationSeconds: null, target: null, loadBasis: "unverified" },
  }];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<PlayerView workout={planned} data={data} busy={false} save={async () => assert.fail("no meaningful value")} changed={() => {}} />);
  });
  const buttons = () => tree.root.findAllByType("button");
  const rows = tree.root.findAll((node) => node.type === "div" && node.props.className === "strengthRow");
  assert.equal(tree.root.findByProps({ "aria-label": "Prescribed warm-ups" }).findAllByType("button").length, 0);
  assert.equal(rows.length, 3);
  assert.match(text(tree), /10 kg target only/);
  await act(async () => buttons().find((node) => node.props["aria-label"] === "Log Set 1")!.props.onClick());
  assert.match(text(tree), /Use Edit to enter a value/);
  assert.equal(tree.root.findAllByType("input")[1].props.value, "");
  await act(async () => tree.root.findAllByType("input")[0].props.onChange({ target: { value: "4" } }));
  await act(async () => tree.root.findAllByType("textarea")[0].props.onChange({ target: { value: "Keep this note draft" } }));
  await act(async () => buttons().filter((node) => node.props.children === "Edit")[1].props.onClick());
  await act(async () => tree.root.findAllByType("input")[0].props.onChange({ target: { value: "5" } }));
  await act(async () => buttons().find((node) => node.props.children === "Cancel")!.props.onClick());
  assert.equal(tree.root.findAllByType("input").length, 0);
  await act(async () => buttons().filter((node) => node.props.children === "Edit")[0].props.onClick());
  assert.equal(tree.root.findAllByType("input")[0].props.value, "4");
  assert.equal(tree.root.findAllByType("textarea")[0].props.value, "Keep this note draft");
  await act(async () => tree.unmount());
});

test("strength conflict keeps the draft locked until an authoritative retry read succeeds", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {}, confirm() { return true; } } });
  let tree!: ReactTestRenderer;
  let failed = false;
  let canRead = false;
  const writes: { expectedItemRevision: number; expectedSessionRevision: number; idempotencyKey: string; item: { actual: { reps: number } } }[] = [];
  const actual = (revision: number, reps: number): SessionResults => ({
    ...data, sessionRevision: revision + 1,
    entries: [{
      id: "entry", item_key: "set", occurrence_id: "exercise-a", kind: "strength_set",
      set_ordinal: 1, revision, session_revision: revision + 1, before_value: null,
      actor_sub: "synthetic", source: "browser", reason: "Fixture", recorded_at: "synthetic",
      value: { reps, load: null, rpe: null, source: "user_reported" },
    }],
  });
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      if (writes.length === 1) {
        failed = true;
        return new Response(null, { status: 409 });
      }
      return Response.json({ actualSessionId: workout.id, sessionRevision: 3 });
    }
    if (failed && !canRead) return new Response(null, { status: 503 });
    return Response.json(!failed ? data : writes.length === 1 ? actual(1, 6) : actual(2, 10));
  };
  try {
    await act(async () => { tree = create(<WorkoutPlayer workout={workout} onBack={() => {}} />); });
    const button = (name: string) => tree.root.findAllByType("button").find(
      (node) => (node.props["aria-label"] ?? node.props.children) === name,
    );
    await act(async () => button("Log Set 1")!.props.onClick());
    assert.match(text(tree), /Retry read to load current server values/);
    assert.doesNotMatch(text(tree), /values refreshed/);
    assert.equal(button("Keep my draft"), undefined);
    assert.equal(button("Use server value"), undefined);
    assert.equal(button("Save")!.props.disabled, true);
    assert.equal(tree.root.findAllByType("input")[0].props.value, "10");
    assert.equal(writes.length, 1);
    canRead = true;
    await act(async () => button("Retry read")!.props.onClick());
    assert.equal(tree.root.findAllByType("input")[0].props.value, "10");
    const row = tree.root.findAll((node) => node.type === "div" && node.props.className === "strengthRow")[1];
    const savedReps = row.children[3];
    assert.equal(typeof savedReps === "string" ? savedReps : savedReps.props.children, 6);
    assert.equal(button("Save")!.props.disabled, true);
    await act(async () => button("Keep my draft")!.props.onClick());
    await act(async () => button("Save")!.props.onClick());
    assert.equal(writes.length, 2);
    assert.equal(writes[1].expectedItemRevision, 1);
    assert.equal(writes[1].expectedSessionRevision, 2);
    assert.equal(writes[1].item.actual.reps, 10);
    assert.notEqual(writes[1].idempotencyKey, writes[0].idempotencyKey);
    assert.equal(tree.root.findAllByType("input").length, 0);
    assert.match(text(tree), /Saved · Logged/);
  } finally {
    if (tree) await act(async () => tree.unmount());
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { window: previousWindow });
  }
});

test("steady and interval sections share Time-first headings and accumulate planned elapsed time", async () => {
  const mixed = structuredClone(workout);
  const snapshot = mixed.snapshot!;
  snapshot.kind = "run";
  const interval = snapshot.exercises[1];
  snapshot.exercises = [
    { ...interval, key: "steady", name: "Steady", durationSeconds: 360, intervalBlocks: undefined },
    interval,
  ];
  snapshot.occurrences = [
    { id: "steady", exercise: 0, key: "steady", type: "exercise" },
    { id: "exercise-b", exercise: 1, key: interval.key, type: "exercise" },
  ];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<PlayerView workout={mixed} data={data} busy={false} save={async () => assert.fail("cardio write")} changed={() => {}} />);
  });
  const table=tree.root.findByType('table')
  assert.equal(table.findAllByType('th')[0].children[0], 'Time')
  assert.deepEqual(table.findByType('tbody').findAllByType('tr').map(r=>r.findAllByType('td')[0].children[0]),
    ['00:00–06:00','06:00–07:00','07:00–07:30','07:30–08:30','08:30–09:00'])
  assert.equal(table.findAllByType('button').length,0)
  await act(async () => tree.unmount());
});

test("rowing has separate targets, exercise notes and exactly one overall note", async () => {
  const planned = structuredClone(workout);
  const snapshot = planned.snapshot!;
  snapshot.kind = "other"; // Historical rowing workouts use this plan kind.
  const exercise = snapshot.exercises[1];
  snapshot.exercises = [exercise];
  snapshot.occurrences = [
    { id: "row", exercise: 0, key: exercise.key, type: "exercise" },
    { id: "work-1", exercise: 0, key: exercise.key, type: "interval", block: 0, repeat: 0, segment: 0 },
  ];
  const [work, recovery] = exercise.intervalBlocks![0].segments;
  Object.assign(work, { label:"Work", modality: "row", durationSeconds: null, targets: [
    { metric: "distance", unit: "m", range: { min: 400, max: 400 } },
    { metric: "rowing_split", unit: "sec/500m", range: { min: 165.5, max: 175.5 } },
    { metric: "stroke_rate", unit: "spm", range: { min: 20, max: 22 } },
  ] });
  Object.assign(recovery, { modality: "row", durationSeconds: 90 });
  const history = { id: "prior", item_key: "prior", set_ordinal: 0, revision: 1, session_revision: 2,
    before_value: null, actor_sub: "synthetic", source: "browser" as const, reason: "Fixture", recorded_at: "synthetic" };
  const saved: SessionResults = { ...data, notes: "Saved overall note", notesRevision: 1, entries: [
    { ...history, kind: "execution_check", occurrence_id: "work-1", value: { checked: true } },
    { ...history, id: "note", item_key: "note", kind: "exercise_note", occurrence_id: "row", value: { notes: "Historical exercise note" } },
  ] };
  const before = structuredClone(saved);
  let tree!: ReactTestRenderer;
  const view = (status: SessionResults["status"]) =>
    <PlayerView workout={planned} data={{ ...saved, status }} busy={false}
      save={async () => assert.fail("read-only observation must not write")} changed={() => {}} />;
  await act(async () => { tree = create(view("in_progress")); });
  const table = tree.root.findByType("table");
  const rows = table.findAllByType("tr").map(row=>row.findAllByType("td").map(cell=>cell.children.join("")));
  assert.deepEqual(table.findAllByType("th").map(cell=>cell.children[0]), ["Time","Seg.","Distance","SPM","Split /500m"]);
  assert.deepEqual(rows.slice(1), [
    ["—", "W1", "400 m", "20–22", "02:45.5–02:55.5"],
    ["01:30", "R1", "", "", ""],
    ["—", "W2", "400 m", "20–22", "02:45.5–02:55.5"],
    ["01:30", "R2", "", "", ""],
  ]);
  assert.equal(table.findAllByType("button").length, 0);
  assert.match(text(tree), /Workout Notes/);
  assert.match(text(tree), /Historical exercise note/);
  assert.equal(tree.root.findAllByType("textarea").length, 1);
  assert.equal(tree.root.findAllByType("textarea").at(-1)!.props.value, "Saved overall note");
  await act(async () => tree.update(view("completed")));
  assert.equal(tree.root.findAllByType("fieldset").at(-1)?.props.disabled, true);
  assert.equal(tree.root.findByType("table").findAllByType("button").length, 0);
  assert.deepEqual(saved, before);
  await act(async () => tree.unmount());
});

test("strength editor uses lb convention for new loads and preserves historical kg and basis", async () => {
  const planned = structuredClone(workout);
  planned.snapshot!.exercises[0].loadBasis = "per_hand";
  const historical: SessionResults = { ...data, entries: [{
    id:"old", item_key:"old", kind:"strength_set", occurrence_id:"exercise-a", set_ordinal:1,
    revision:1, session_revision:2, before_value:null, actor_sub:"synthetic", source:"browser", reason:"Fixture",
    recorded_at:"synthetic", value:{reps:5,load:{value:18,unit:"kg",basis:"added"},rpe:null,source:"user_reported"},
  }] };
  const writes: unknown[] = [];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<PlayerView workout={planned} data={historical} busy={false} save={async item=>{ writes.push(item); }} changed={() => {}} />);
  });
  const buttons = () => tree.root.findAllByType("button");
  for (const [index, unit, basis] of [[0,"kg","added"],[1,"lb","per_hand"]] as const) {
    await act(async () => buttons().filter(node=>node.props.children==="Edit")[index].props.onClick());
    assert.ok(tree.root.findAllByType("label").some(node => node.props.children[0] === `Load (${unit})`));
    assert.equal(tree.root.findAllByType("fieldset").filter(n=>n.props["aria-label"]==="Set "+(index+1))[0].findAllByType("select").length,1);
    await act(async () => tree.root.findAllByType("input")[1].props.onChange({target:{value:"22"}}));
    await act(async () => buttons().find(node=>node.props.children==="Save")!.props.onClick());
    assert.deepEqual((writes[index] as {actual:{load:unknown}}).actual.load,{value:22,unit,basis});
  }
  await act(async () => tree.unmount());
});

test("server session state controls View, Resume, and finalized labels independently of the demo badge", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  let current: WorkoutSession | null = null;
  let posts = 0;
  const destinations:string[]=[];
  let tree: ReactTestRenderer | undefined;
  Object.assign(globalThis, { window: { location:{href:"https://synthetic.invalid/app?date=2026-11-01",assign:(url:string)=>destinations.push(url)}, addEventListener() {}, removeEventListener() {}, confirm() { return true; } } });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("/api/training/results")) return Response.json({ ...data, status: current?.status });
    if (init?.method === "POST") {
      posts++;
      current ??= workout;
    }
    return Response.json({ workout: current });
  };
  const render = (isSyntheticDemo: boolean) => <SessionStart workoutId="synthetic-plan" prescriptionRevision={1} isSyntheticDemo={isSyntheticDemo} />;
  const button = (name: string) => tree!.root.findAllByType("button").find(node => node.props.children === name);
  async function click(name: string) {
    assert.ok(button(name));
    await act(async () => { button(name)!.props.onClick(); });
  }
  async function mount(isSyntheticDemo: boolean) {
    await act(async () => { tree?.unmount(); tree = create(render(isSyntheticDemo)); });
  }
  try {
    await mount(true);
    assert.ok(button("View Workout"));
    assert.doesNotMatch(text(tree!), /previously started for testing/);
    await click("View Workout");
    assert.equal(posts,0);
    current=workout;
    await mount(true);
    assert.match(destinations.at(-1)!, /date=2026-11-01&player=synthetic-plan/);
    assert.ok(button("Resume Workout"));
    assert.match(text(tree!), /previously started for testing/);
    await click("Resume Workout");
    assert.match(destinations.at(-1)!, /date=2026-11-01&player=synthetic-plan/);
    assert.ok(button("Resume Workout"));
    assert.equal(posts, 0);
    await mount(false);
    assert.ok(button("Resume Workout"));
    assert.doesNotMatch(text(tree!), /Demo session/);
    current = { ...workout, status: "completed" };
    await mount(true);
    assert.ok(button("View finalized session"));
    await click("View finalized session");
    assert.equal(posts, 0);
    assert.match(text(tree!), /Finalized · read only/);
    assert.equal(tree!.root.findAllByType("button").some(node => node.props["aria-pressed"] !== undefined), false);
  } finally {
    if (tree) await act(async () => tree!.unmount());
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { window: previousWindow });
  }
});

test("invalid strength reps and load explain the limits without a save request", async () => {
  let tree!: ReactTestRenderer;
  let writes = 0;
  let lastWrite: unknown;
  await act(async () => {
    tree = create(
      <PlayerView
        workout={workout}
        data={data}
        busy={false}
        save={async (item) => { writes++; lastWrite = item; }}
        changed={() => {}}
      />,
    );
  });
  try {
    const edit = tree.root.findAllByType("button").find((node) => node.props.children === "Edit")!;
    await act(async () => edit.props.onClick());
    const input = (index: number) => tree.root.findAllByType("input")[index];
    const save = () => tree.root.findAllByType("button").find((node) => node.props.children === "Save")!;
    await act(async () => input(0).props.onChange({ target: { value: "501" } }));
    await act(async () => save().props.onClick());
    assert.match(text(tree), /Reps must be a whole number between 0 and 500/);
    assert.equal(input(0).props.value, "501");
    assert.equal(writes, 0);
    await act(async () => input(0).props.onChange({ target: { value: "1.5" } }));
    await act(async () => save().props.onClick());
    assert.match(text(tree), /Reps must be a whole number between 0 and 500/);
    assert.equal(writes, 0);
    await act(async () => input(0).props.onChange({ target: { value: "-1" } }));
    await act(async () => save().props.onClick());
    assert.equal(writes, 0);

    await act(async () => input(0).props.onChange({ target: { value: "500" } }));
    await act(async () => input(1).props.onChange({ target: { value: "2001" } }));
    await act(async () => save().props.onClick());
    assert.match(text(tree), /Load must be between 0 and 2,000 lb or kg/);
    assert.equal(input(1).props.value, "2001");
    assert.equal(writes, 0);
    await act(async () => input(1).props.onChange({ target: { value: "-2" } }));
    await act(async () => save().props.onClick());
    assert.equal(writes, 0);
    await act(async () => input(1).props.onChange({ target: { value: "2000" } }));
    assert.doesNotMatch(text(tree), /Load must be between 0 and 2,000 lb or kg/);
    await act(async () => save().props.onClick());
    assert.equal(writes, 1);
    // The save stub does not update server-provided props; assert the write
    // boundary rather than fabricating a confirmed readback.
    assert.deepEqual(lastWrite, {
      kind: "strength_set",
      occurrenceId: "exercise-a",
      setOrdinal: 1,
      actual: {
        reps: 500,
        load: { value: 2000, unit: "lb", basis: "total" },
        rpe: null,
        source: "user_reported",
      },
    });
  } finally {
    await act(async () => tree.unmount());
  }
});

test("strength draft validation uses the server's numeric boundaries", () => {
  assert.equal(validateStrengthDraft("", ""), null);
  assert.equal(validateStrengthDraft("0", "0"), null);
  assert.equal(validateStrengthDraft("500", "2000"), null);
  assert.equal(validateStrengthDraft("10", "175.5"), null);
  assert.match(validateStrengthDraft("501", "") ?? "", /Reps/);
  assert.match(validateStrengthDraft("1.5", "") ?? "", /Reps/);
  assert.match(validateStrengthDraft("-1", "") ?? "", /Reps/);
  assert.match(validateStrengthDraft("1", "2001") ?? "", /Load/);
  assert.match(validateStrengthDraft("1", "-1") ?? "", /Load/);
  assert.match(validateStrengthDraft("1", "Infinity") ?? "", /Load/);
});

test('completed device-evidence notice follows pinned cardio modality, not timing alone', () => {
  const timedStrength = structuredClone(workout);
  timedStrength.snapshot!.kind = 'strength';
  timedStrength.snapshot!.exercises = [timedStrength.snapshot!.exercises[0]];
  timedStrength.snapshot!.exercises[0].durationSeconds = 90;
  timedStrength.snapshot!.exercises[0].warmups = [{
    phase:'warmup', modality:'strength', label:'Timed strength warmup',
    durationSeconds:45, targets:[], rpe:null,
  }];
  assert.equal(hasCardioExercise(timedStrength), false);

  const strengthOnlyWarmup = structuredClone(timedStrength);
  strengthOnlyWarmup.snapshot!.exercises[0].intervalBlocks = [{
    repeat:2, segments:[{
      phase:'work', modality:'strength', label:'Timed strength interval',
      durationSeconds:30, targets:[], rpe:null,
    }],
  }];
  assert.equal(hasCardioExercise(strengthOnlyWarmup), false);

  const mixed = structuredClone(timedStrength);
  mixed.snapshot!.exercises[0].warmups!.push({
    phase:'warmup', modality:'run', label:'Easy jog', durationSeconds:60,
    targets:[], rpe:null,
  });
  assert.equal(hasCardioExercise(mixed), true);

  const legacy = structuredClone(timedStrength);
  legacy.snapshot!.kind = 'other';
  legacy.snapshot!.exercises = [{
    ...legacy.snapshot!.exercises[0], sets:null, reps:null, repsRange:undefined,
    warmups:[], durationSeconds:600, target:{value:5.5,unit:'mph'},
  }];
  assert.equal(hasCardioExercise(legacy), true);
  const legacyMetric = structuredClone(legacy);
  legacyMetric.snapshot!.exercises[0].target = null;
  legacyMetric.snapshot!.exercises[0].targets = [{
    metric:'speed', unit:'mph', range:{min:5,max:6},
  }];
  assert.equal(hasCardioExercise(legacyMetric), true);
  const unspecified = structuredClone(legacyMetric);
  unspecified.snapshot!.exercises[0].targets = [];
  assert.equal(hasCardioExercise(unspecified), false);
});

test('completion summary counts saved strength sets but never assumes absent cardio or missing sets', () => {
  const logged: SessionResults = { ...data, notes:'Synthetic saved', entries: [{
    id:'one',item_key:'strength_set:exercise-a:1',kind:'strength_set',occurrence_id:'exercise-a',
    set_ordinal:1,revision:1,session_revision:2,value:{reps:0,load:null,rpe:null,source:'user_reported'},
    before_value:null,actor_sub:'synthetic',source:'browser',reason:'Fixture',recorded_at:'2026-01-01',
  }] }
  assert.deepEqual(completionSummary(workout,logged),{prescribed:2,recorded:1,unrecorded:1,notes:'Synthetic saved'})
  const cardio = structuredClone(workout)
  cardio.snapshot!.kind = 'run'
  cardio.snapshot!.exercises = [cardio.snapshot!.exercises[1]]
  cardio.snapshot!.occurrences = [{id:'exercise-b',exercise:0,key:'synthetic-run',type:'exercise'}]
  assert.deepEqual(completionSummary(cardio,{...data,entries:[]}),{prescribed:0,recorded:0,unrecorded:0,notes:''})
})
test('ambiguous completion requires exact idempotency retry and verified completed read',async()=>{
  const commands:string[]=[]
  let lost=true, readStatus='in_progress'
  const fetcher=async(_url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){
      commands.push(String(init.body))
      if(lost){lost=false;throw Error('synthetic lost response')}
      readStatus='completed'
      return Response.json({actualSessionId:workout.id,sessionRevision:2})
    }
    return Response.json({...data,status:readStatus,sessionRevision:2})
  }
  const command={operation:'complete_workout',idempotencyKey:'synthetic-key'}
  await assert.rejects(completePlayerWorkout(fetcher,workout.id,command),e=>e instanceof PlayerError&&e.kind==='failed')
  assert.equal(readStatus,'in_progress')
  assert.equal((await completePlayerWorkout(fetcher,workout.id,command)).status,'completed')
  assert.deepEqual(commands,[JSON.stringify(command),JSON.stringify(command)])
  await assert.rejects(completePlayerWorkout(fetcher,workout.id,{...command,sessionRpe:0}),
    e=>e instanceof PlayerError && e.kind==='failed')
  await assert.rejects(completePlayerWorkout(async()=>Response.json({actualSessionId:workout.id,sessionRevision:2}),
    workout.id,command),e=>e instanceof PlayerError)
})
test('player completion confirms partial strength and notes, then becomes read-only; unsaved drafts warn',async()=>{
  const previousFetch=globalThis.fetch,previousWindow=globalThis.window
  Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true}}})
  let server:SessionResults={...data,notes:'Saved synthetic notes'},postBody:unknown=null,tree!:ReactTestRenderer
  globalThis.fetch=(async(_url:unknown,init?:RequestInit)=>{
    if(init?.method==='POST'){
      postBody=JSON.parse(String(init.body))
      server={...server,status:'completed',sessionRevision:2,sessionRpe:(postBody as {sessionRpe:number}).sessionRpe}
      return Response.json({actualSessionId:workout.id,sessionRevision:2})
    }
    return Response.json(server)
  }) as typeof fetch
  try{
    await act(async()=>{tree=create(<WorkoutPlayer workout={workout} onBack={()=>{}}/>)})
    const click=(label:string)=>tree.root.findAllByType('button').find(b=>b.props.children===label)!.props.onClick()
    const effort=tree.root.findAllByType('label').find(l=>l.props.children[0]==='Session RPE')!.findByType('select')
    assert.equal(effort.props.value,'')
    assert.ok(effort.props.required)
    assert.ok(tree.root.findAllByType('button').find(b=>b.props.children==='Complete Workout')!.props.disabled)
    assert.match(text(tree),/Select a Session RPE/)
    assert.deepEqual(effort.findAllByType('option').slice(1).map(o=>o.props.children),Array.from({length:21},(_,i)=>String(i/2)))
    await act(async()=>effort.props.onChange({target:{value:'7.5'}}))
    await act(async()=>click('Complete Workout'))
    await act(async()=>effort.props.onChange({target:{value:''}}))
    assert.ok(tree.root.findAllByType('button').find(b=>b.props.children==='Confirm Complete Workout')!.props.disabled)
    await act(async()=>effort.props.onChange({target:{value:'7.5'}}))
    assert.match(text(tree),/Unrecorded: /)
    assert.match(text(tree),/Saved synthetic notes/)
    await act(async()=>click('Confirm Complete Workout'))
    assert.equal((postBody as {operation:string}).operation,'complete_workout')
    assert.equal((postBody as {sessionRpe:number}).sessionRpe,7.5)
    assert.match(text(tree),/Completed — workout saved/)
    assert.match(text(tree),/Device results not yet attached/)
    assert.equal(tree.root.findAllByType('button').some(b=>b.props.children==='Complete Workout'),false)
    assert.equal(tree.root.findAllByType('fieldset').every(f=>f.props.disabled),true)
    await act(async()=>tree.unmount())
  } finally {globalThis.fetch=previousFetch;Object.assign(globalThis,{window:previousWindow})}
})
test('unverified note save identifies the field and prevents finalization',async()=>{
  const previousFetch=globalThis.fetch,previousWindow=globalThis.window
  Object.assign(globalThis,{window:{addEventListener(){},removeEventListener(){},confirm(){return true}}})
  let posts=0,tree!:ReactTestRenderer
  globalThis.fetch=(async(_url:unknown,init?:RequestInit)=>{
    if(init?.method==='POST'){posts++;return Response.json({})}
    return Response.json(data)
  }) as typeof fetch
  try{
    await act(async()=>{tree=create(<WorkoutPlayer workout={workout} onBack={()=>{}}/>)})
    await act(async()=>tree.root.findAllByType('select').find(s=>s.props.required)!.props.onChange({target:{value:'0'}}))
    await act(async()=>tree.root.findAllByType('textarea').at(-1)!.props.onChange({target:{value:'Unsaved synthetic note'}}))
    const click=(label:string)=>tree.root.findAllByType('button').find(b=>b.props.children===label)!.props.onClick()
    await act(async()=>click('Complete Workout'))
    await act(async()=>click('Confirm Complete Workout'))
    assert.match(text(tree),/Overall Workout Notes.*Notes save unverified/)
    assert.equal(posts,1)
    await act(async()=>tree.unmount())
  }finally{globalThis.fetch=previousFetch;Object.assign(globalThis,{window:previousWindow})}
})

test('prescribed duration prose and routine clocks preserve units and precision',async()=>{
  const { durationWords, durationClock, instructionDurations }=await import('../lib/training/duration')
  assert.deepEqual([150,180,45,61].map(durationWords),['2.5 minutes','3 minutes','45 seconds','1 minute 1 second'])
  assert.equal(instructionDurations('Rest for 150s then hold for 45 sec. Pace 150s/500m.'),'Rest for 2.5 minutes then hold for 45 seconds. Pace 150s/500m.')
  assert.equal(durationClock(3600),'01:00:00')
  assert.equal(durationClock(150.25,true),'02:30.25')
  assert.equal(durationClock(150,true),'02:30')
})

test("cycling groups contiguous native phases, retaining unknown clocks, instructions and mixed resistance units", async()=>{
  const snapshot=structuredClone(workout.snapshot!)
  snapshot.kind='bike'
  const segment=(phase:'work'|'recovery'|'transition'|'cooldown',label:string,durationSeconds:number|null,unit:'%'|'level')=>({
    modality:'bike' as const,phase,label,durationSeconds,rpe:{min:3,max:4},
    targets:[{metric:'resistance' as const,unit,range:{min:0,max:0}}]})
  snapshot.exercises=[{key:'ride',name:'Synthetic ride',sets:null,reps:null,durationSeconds:null,target:null,restSeconds:null,notes:null,
    targets:[{metric:'cycling_cadence',unit:'rpm',range:{min:75,max:86}}],
    intervalBlocks:[{repeat:2,segments:[segment('work','First cue',30,'%'),segment('recovery','Ease back',10,'level')]},
      {repeat:1,segments:[segment('transition','Transition cue',null,'%'),segment('work','Second cue',60,'level'),segment('cooldown','Finish',20,'%')]}]}]
  let tree!:ReactTestRenderer
  await act(async()=>{tree=create(<CardioPhaseTable sport="bike" snapshot={snapshot}/>)})
  const phases=tree.root.findAllByType('summary').filter(node=>node.findAllByType('strong').length)
  const header=(n:typeof phases[number])=>n.findAllByType('span').map(span=>span.children.filter(c=>typeof c==='string').join('').trim())
  assert.deepEqual(phases.map(n=>n.findByType('strong').children[0]),['Main Set','Transition','Main Set','Cooldown'])
  assert.deepEqual(phases.map(header),[['00:00–01:20','01:20'],['01:20–—','—'],['—–—','01:00'],['—–—','00:20']])
  assert.deepEqual(tree.root.findAllByType('tbody').flatMap(n=>n.findAllByType('tr').filter(r=>r.findAllByType('td').length>1).map(r=>r.findAllByType('td')[1].findAllByType('button')[0]?.children[0] ?? r.findAllByType('td')[1].children[0])),['W1','R1','W2','R2','Transition 1','W3','Finish'])
  assert.match(text(tree),/75–86/);assert.doesNotMatch(text(tree),/RPM/);
  assert.match(text(tree),/Transition cue/);assert.match(text(tree),/Second cue/);assert.match(text(tree),/0 level/);assert.match(text(tree),/0 %/)
  await act(async()=>tree.unmount())
})

test("cycling codes count prescribed work and recovery independently across blocks and keep each cue in its table", async()=>{
  const snapshot=structuredClone(workout.snapshot!)
  const exercise=snapshot.exercises[0]
  const label='Hard or moderate depending on comfort; stay seated through the transition'
  const step=(phase:'work'|'recovery',label:string)=>({
    modality:'bike' as const,phase,label,durationSeconds:60,rpe:null,
    targets:[{metric:'power' as const,unit:'W' as const,range:{min:123,max:123}}]})
  snapshot.exercises=[{...exercise,warmups:[],targets:[],intervalBlocks:[
    {repeat:1,segments:[step('work','Hard'),step('recovery','Recovery')]},
    {repeat:1,segments:[step('work','Moderate'),step('recovery','Recovery'),step('work',label)]},
  ]}]
  const last=snapshot.exercises[0].intervalBlocks![1].segments[2]
  last.rpe={min:0,max:2}
  last.targets.push({metric:'speed',unit:'km/h',range:{min:17,max:19}},{metric:'cycling_cadence',unit:'rpm',range:null})
  const original=structuredClone(snapshot)
  let tree!:ReactTestRenderer
  await act(async()=>{tree=create(<CardioPhaseTable sport="bike" snapshot={snapshot}/>)})
  const tbody=tree.root.findByType('tbody')
  const dataRows=tbody.findAllByType('tr').map(tr=>tr.findAllByType('td')).filter(cells=>cells.length>1)
  assert.equal(tbody.findAllByType('tr').length,5)
  assert.deepEqual(dataRows.map(cells=>cells[1].findAllByType('button')[0]?.children[0] ?? cells[1].children[0]),['H1','R1','M2','R2','W3'])
  const button=tbody.findByType('button')
  const cue=tree.root.findByProps({id:button.props.popoverTarget})
  assert.equal(cue.findByType('p').children.join(''),label+' · speed 17–19 km/h · cycling cadence Unspecified rpm')
  assert.doesNotMatch(text(tree),/RPE/)
  assert.equal(tbody.findAllByType('td').filter(td=>td.children.join('')==='123').length,5)
  assert.match(text(tree),/H = Hard · R = Recovery · M = Moderate · W = Work/)
  assert.doesNotMatch(text(tree),/Segment instructions/)
  assert.deepEqual(snapshot,original)
  await act(async()=>tree.unmount())
})

test("cardio columns use only finite pinned row targets across modalities and session states", async () => {
  type Segment = import("../lib/training/context-models").Segment;
  type Target = Segment["targets"][number];
  const speed: Target = {metric:"speed", unit:"mph", range:{min:6,max:7}};
  const pace: Target = {metric:"pace", unit:"sec/mi", range:{min:540,max:540}};
  const incline: Target = {metric:"incline", unit:"%", range:{min:0,max:0}};
  const distance: Target = {metric:"distance", unit:"m", range:{min:400,max:400}};
  const stroke: Target = {metric:"stroke_rate", unit:"spm", range:{min:20,max:22}};
  const split: Target = {metric:"rowing_split", unit:"sec/500m", range:{min:120,max:125}};
  const cases: [Segment["modality"] | "swim", Target[], string[], string[]][] = [
    ["run", [speed], ["Speed (mph)"], ["6–7"]],
    ["run", [pace], ["Pace"], ["540 sec/mi"]],
    ["run", [incline], [], []],
    ["run", [speed, incline], ["Speed (mph)"], ["6–7"]],
    ["run", [{...incline,range:{min:0,max:2}}], ["Incline"], ["0–2%"]],
    ["run", [speed,{...speed,unit:"km/h"},pace,distance], ["Speed","Pace","Target"], ["6–7 mph · 6–7 km/h","540 sec/mi","distance 400 m"]],
    ["run", [{...speed,range:null}], [], []],
    ["row", [distance], ["Distance"], ["400 m"]],
    ["row", [stroke], ["SPM"], ["20–22"]],
    ["row", [split], ["Split /500m"], ["02:00–02:05"]],
    ["row", [{...split,range:{min:0,max:Infinity}}], [], []],
    ["bike", [{metric:"resistance",unit:"level",range:{min:0,max:2}}], ["Resistance"], ["0–2 level"]],
    ["ski", [distance], ["Target"], ["distance 400 m"]],
    ["swim", [distance], ["Target"], ["distance 400 m"]],
    ["other", [], [], []],
  ];
  for (const [modality, targets, headers, values] of cases) {
    for (const status of ["in_progress","completed"] as const) {
      const pinned = structuredClone(workout);
      pinned.status = status;
      const segments = pinned.snapshot!.exercises[1].intervalBlocks![0].segments;
      const segmentModality = modality === "swim" ? "other" : modality;
      if (modality === "swim") pinned.snapshot!.kind = "swim";
      segments[0] = {...segments[0], modality:segmentModality, targets};
      segments[1] = {...segments[1], modality:segmentModality};
      const before = structuredClone(pinned);
      let tree!: ReactTestRenderer;
      await act(async () => {tree = create(<PlayerView workout={pinned} data={{...data,status}} busy={false}
        save={async () => assert.fail("prescription display wrote a result")} changed={()=>{}} />)});
      const table = tree.root.findByProps({"aria-label":"Prescribed cardio"});
      const rows = table.findAllByProps({role:"row"}).map(row=>row.children.map(cell=>
        typeof cell === "string" ? cell : cell.props["aria-label"] ?? cell.props.children));
      assert.deepEqual(rows[0], ["Time","Segment",...headers]);
      assert.deepEqual(rows[1].slice(2), values);
      assert.deepEqual(rows[2].slice(2), headers.map(()=>""));
      assert.equal(rows.length, 5);
      assert.deepEqual(pinned,before);
      await act(async()=>tree.unmount());
    }
  }
});

test("running uses one grade decision across repeated blocks and preserves missing versus zero", async()=>{
  const snapshot=structuredClone(workout.snapshot!)
  snapshot.kind="run"
  const exercise=snapshot.exercises[1]
  snapshot.exercises=[exercise]
  const [work,rest]=exercise.intervalBlocks![0].segments
  const grade=(min:number,max=min)=>({metric:'incline' as const,unit:'%' as const,range:{min,max}})
  exercise.warmups=[{...work,phase:'warmup',label:'Easy jog',targets:[grade(0)]}]
  exercise.intervalBlocks!.push({repeat:1,segments:[{...work,phase:'cooldown',label:'Ease off',targets:[]}]})
  work.label='Hard effort · RPE 7–8'
  work.rpe={min:7,max:8}
  rest.durationSeconds=null
  for(const target of [undefined,grade(0),grade(0,2),grade(-1,0)]){
    work.targets=target?[target]:[]
    const original=structuredClone(snapshot)
    const show=target && (target.range.min!==0 || target.range.max!==0)
    let tree!:ReactTestRenderer
    await act(async()=>{tree=create(<CardioPhaseTable sport="run" snapshot={snapshot}/>)})
    const tables=tree.root.findAllByType('table')
    assert.equal(tables.length,3)
    for(const table of tables)assert.deepEqual(table.findAllByType('th').map(c=>c.children[0]),show?['Time','Seg.','Incline']:['Time','Seg.'])
    const cells=tables.map(t=>t.findByType('tbody').findAllByType('tr').map(r=>r.findAllByType('td').map(c=>c.children.join(''))))
    assert.deepEqual(cells.map(rows=>rows.length),[1,4,1])
    if(show){
      assert.equal(cells[0][0][2],'0%')
      assert.equal(cells[1][0][2],target.range.min===0?'0–2%':'-1–0%')
      assert.equal(cells[1][1][2],'')
      assert.equal(cells[2][0][2],'')
    }
    assert.equal(cells[1][2][0],'01:00')
    assert.doesNotMatch(text(tree),/RPE|Hard effort/)
    assert.deepEqual(snapshot,original)
    await act(async()=>tree.unmount())
  }
})

test('steady cardio keeps single speed targets and zero values, with one truthful card',async()=>{
  for(const sport of ['run','bike','row'] as const){
    const snapshot=structuredClone(workout.snapshot!)
    snapshot.kind=sport
    const exercise=snapshot.exercises[1]
    snapshot.exercises=[exercise]
    delete exercise.intervalBlocks
    exercise.target=sport==='run'?{value:5,unit:'mph'}:null
    exercise.targets=[sport==='run'?{metric:'speed',range:{min:5,max:5},unit:'mph'}:
      sport==='bike'?{metric:'power',unit:'W',range:{min:0,max:0}}:{metric:'stroke_rate',unit:'spm',range:{min:0,max:0}}]
    let tree!:ReactTestRenderer
    await act(async()=>{tree=create(<CardioPhaseTable sport={sport} snapshot={snapshot}/>)})
    assert.equal(tree.root.findByType('summary').findByType('strong').children[0],{run:'Steady Run',row:'Steady Row',bike:'Steady Ride'}[sport])
    const cells=tree.root.findByType('tbody').findByType('tr').findAllByType('td')
    assert.equal(cells[2].children[0],sport==='run'?'5':'0')
    await act(async()=>tree.unmount())
  }
})

test('compact codes omit duplicate targets without losing qualifications or additional metrics',async()=>{
  const snapshot=structuredClone(workout.snapshot!)
  const exercise=snapshot.exercises[1]
  snapshot.exercises=[exercise]
  const step=exercise.intervalBlocks![0].segments[0]
  step.modality='bike'
  step.targets=[{metric:'power',unit:'W',range:{min:200,max:200}}]
  exercise.intervalBlocks=[{repeat:1,segments:[
    {...step,label:'Hard effort @ 200 W · RPE 8'},
    {...step,label:'Easy recovery',phase:'recovery'},
    {...step,label:'Moderate effort (200 watts)'},
    {...step,label:'Stay below 200 W if cadence drops'},
    {...step,label:'Work at 210 W'},
    {...step,label:'Work',targets:[...step.targets,{metric:'distance',unit:'km',range:{min:2,max:2}}]},
  ]}]
  const before=structuredClone(snapshot)
  let tree!:ReactTestRenderer
  await act(async()=>{tree=create(<CardioPhaseTable snapshot={snapshot} sport="bike"/>)})
  const tbody=tree.root.findByType('tbody')
  assert.equal(tbody.findAllByType('tr').length,6)
  assert.deepEqual(tbody.findAllByType('button').map(button=>button.children[0]),['W3','W4','W5'])
  assert.deepEqual(tree.root.findAllByType('p').map(p=>p.children[0]),['Stay below 200 W if cadence drops','Work at 210 W','distance 2 km'])
  assert.doesNotMatch(text(tree),/RPE|Hard effort|Easy recovery|Moderate effort/)
  assert.deepEqual(snapshot,before)
  await act(async()=>tree.unmount())
})

test('only running removes matching elapsed annotations and retains uncertain timing as a cue', async () => {
  const cases = [
    ['00:00–02:00 Walk', 'Walk'],
    ['Easy jog (0:00 — 2:00)', 'Easy jog'],
    ['Walk:00:00-02:00', 'Walk'],
    ['00 : 00 – 02 : 00 | Jog 30 seconds', 'Jog 30 seconds'],
    ['00:00:00–00:02:00', 'Warm-up 1'],
    ['00:00–03:00 Walk', 'Walk', 'cue'],
    ['Walk until 00:00–02:00', 'Warm-up 1', 'cue'],
    ['00:00–02:00 /mi split', 'Warm-up 1', 'cue'],
    ['Run @ 00:00–02:00', 'Warm-up 1', 'cue'],
    ['Target split — 00:00–02:00', 'Warm-up 1', 'cue'],
    ['Pace 07:00–08:00 per mile', 'Warm-up 1', 'cue'],
    ['Walk 30s then jog', 'Walk 30s then jog'],
    ['00:00–02:00 Walk', 'Walk', 'unknown'],
  ]
  for (const sport of ['run','bike','row'] as const) {
    for (const [label, action, exception] of cases) {
      const snapshot=structuredClone(workout.snapshot!)
      const exercise=snapshot.exercises[1]
      snapshot.exercises=[exercise]
      const step=exercise.intervalBlocks![0].segments[0]
      exercise.warmups=[]
      exercise.intervalBlocks=[{repeat:1,segments:[{...step,phase:'warmup',label,targets:[],
        durationSeconds:exception==='unknown'?null:120}]}]
      const original=structuredClone(snapshot)
      let tree!:ReactTestRenderer
      await act(async()=>{tree=create(<CardioPhaseTable snapshot={snapshot} sport={sport}/>)})
      const cells=tree.root.findByType('tbody').findByType('tr').findAllByType('td')
      assert.equal(cells[0].children.join(''),exception==='unknown'?'—':'00:00–02:00')
      if (sport==='run' && exception) {
        const trigger=cells[1].findByType('button')
        assert.equal(trigger.children.join(''),action)
        assert.equal(tree.root.findByProps({id:trigger.props.popoverTarget}).findByType('p').children.join(''),label)
      } else if (sport !== 'run' || action.length > 12) {
        const trigger=cells[1].findByType('button')
        assert.equal(trigger.children.join(''),'Warm-up 1')
        assert.equal(tree.root.findByProps({id:trigger.props.popoverTarget}).findByType('p').children.join(''),sport==='run'?action:label)
      } else assert.equal(cells[1].children.join(''),action)
      assert.deepEqual(snapshot,original)
      await act(async()=>tree.unmount())
    }
  }
})

test("working set adjustments keep the original dose, pending totals and safe limits",async()=>{
  let tree!:ReactTestRenderer
  for(const count of [1,3,50]){
    const current:SessionResults={...data,entries:[{
      id:'count',item_key:'set_count:exercise-a:0',kind:'set_count',occurrence_id:'exercise-a',
      set_ordinal:0,revision:1,session_revision:2,value:{count},before_value:null,
      actor_sub:'synthetic',source:'browser',reason:'Fixture',recorded_at:'2026-01-01',
    }]}
    assert.deepEqual(completionSummary(workout,current),{prescribed:2,recorded:0,adjusted:count,
      omitted:Math.max(2-count,0),extra:Math.max(count-2,0),unrecorded:count,notes:''})
    await act(async()=>{tree=create(<PlayerView workout={workout} data={current} busy={false}
      save={async()=>{throw Error("unexpected write")}} changed={()=>{}} />)})
    const buttons=tree.root.findAllByType('button')
    assert.equal(buttons.find(b=>b.props['aria-label']?.startsWith('Remove set'))?.props.disabled,count===1)
    assert.equal(buttons.find(b=>/^(Add|Restore) set/.test(b.props['aria-label']))?.props.disabled,count===50)
    await act(async()=>tree.unmount())
  }
})

test('cooldown limits require matching explicit cues and whole-watt ranges',async()=>{
  const snapshot=structuredClone(workout.snapshot!)
  const exercise=snapshot.exercises[0]
  const cases:[string,number,number,string][]=[
    ['Cooldown below 90 W',0,89,'<90'],
    ['Cooldown below 90 W',0,90,'0–90'],
    ['Easy',0,89,'0–89'],
    ['Cooldown below 90 W',20,89,'20–89'],
    ['Cooldown below 90 W',0,89.5,'0–89.5']
  ]
  snapshot.exercises=[{...exercise,warmups:[],targets:[],intervalBlocks:[{repeat:1,
    segments:cases.map(([label,min,max])=>({label,modality:'bike',phase:'cooldown',durationSeconds:60,rpe:null,
      targets:[{metric:'power',unit:'W',range:{min,max}}]}))}]}]
  const before=structuredClone(snapshot)
  let tree!:ReactTestRenderer
  await act(async()=>{tree=create(<CardioPhaseTable sport="bike" snapshot={snapshot}/>)})
  const rows=tree.root.findByType('tbody').findAllByType('tr')
  assert.deepEqual(rows.map(r=>r.findAllByType('td')[2].children.join('')),cases.map(c=>c[3]))
  assert.deepEqual(snapshot,before)
  await act(async()=>tree.unmount())
})
