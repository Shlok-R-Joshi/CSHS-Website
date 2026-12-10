const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const script = fs.readFileSync(
  path.join(__dirname, "../booking/TutoringPage.html"), "utf8",
).match(/<script>([\s\S]*?)<\/script>/)[1];
const noResponse = Symbol("no response");
const pause = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

// Execute the actual page handlers with a small DOM and controlled Google replies.
function app(options = {}) {
  const elements = new Map(), all = [], timers = new Map(), calls = [];
  const replies = options.replies || {}, late = [], storage = options.storage || new Map(), listeners = {};
  let timerId = 0;
  class Element {
    constructor(tag = "div") {
      this.tag = tag;
      this.children = [];
      this.style = {};
      this.dataset = {};
      this.elements = {};
      this.value = "";
      this.textContent = "";
      this.hidden = false;
      this.resetCount = 0;
      all.push(this);
    }
    append(...children) {
      this.children.push(...children);
      children.forEach(child => { if (typeof child === "object") child.parentElement = this; });
      if (this.tag === "select" && !this.value && this.children.length)
        this.value = this.children[0].value;
    }
    replaceChildren(...children) { this.children = children; }
    get options() { return this.children.filter((e) => e.tag === "option"); }
    setAttribute() {}
    addEventListener() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
    remove() { this.removed = true; }
    reset() { this.resetCount++; }
    querySelectorAll(selector) {
      const descendants = this.children.flatMap((child) =>
        typeof child === "string" ? [] : [child, ...child.querySelectorAll("*")],
      );
      return selector === "input:checked"
        ? descendants.filter((e) => e.tag === "input" && e.checked)
        : descendants;
    }
  }
  const get = (id) => {
    if (!elements.has(id)) {
      const e = new Element();
      e.id = id;
      elements.set(id, e);
    }
    return elements.get(id);
  };
  const course = new Element("select");
  course.value = "AP Computer Science A";
  get("help-form").elements.date = new Element("input");
  get("help-form").elements.other = new Element("input");
  get("help-form").data = {
    name: "Student One", course: course.value, other: "",
    details: "Loops\nArrays", date: "2026-10-15",
  };
  get("tutor-form").data = { name: "Tutor One", other: "" };
  get("workspace").hidden = true;
  get("check-code").hidden = true;
  let success, failure;
  const runner = new Proxy({}, {
    get(target, method) {
      if (method === "withSuccessHandler") return (fn) => { success = fn; return runner; };
      if (method === "withFailureHandler") return (fn) => { failure = fn; return runner; };
      return (...args) => {
        calls.push({ method, args });
        const result = (replies[method] || []).shift();
        if (result === noResponse) late.push({ success, failure });
        else if (result instanceof Error) failure(result);
        else success(result);
      };
    },
  });
  const context = {
    console, crypto, URLSearchParams, Date, Intl,
    location: { search: "" },
    window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    sessionStorage: {
      getItem(key) { if (options.storageBlocked) throw Error("Storage blocked"); return storage.get(key) || null; },
      setItem(key, value) { if (options.storageBlocked) throw Error("Storage blocked"); storage.set(key, String(value)); },
      removeItem(key) { if (options.storageBlocked) throw Error("Storage blocked"); storage.delete(key); },
    },
    FormData: class { constructor(form) { return Object.entries(form.data); } },
    document: {
      body: new Element("body"),
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => text,
      querySelector: (selector) => selector === "select.course" ? course : get("other-course"),
      querySelectorAll: (selector) => selector === ".page"
        ? ["help", "volunteer", "mine", "organizer"].map(get)
        : selector === "button" ? all.filter((e) => e.tag === "button") : [],
    },
    google: { script: { run: runner, url: { getLocation: (fn) => fn({ parameter: {} }) } } },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(script, context);
  for (const id of ["student-times", "tutor-times", "tutor-courses"])
    get(id).querySelectorAll("*").find((e) => e.tag === "input").checked = true;
  return {
    get, replies, calls, late, course, all, storage,
    storageEvent(event) { listeners.storage(event); },
    async submit(id) {
      const target = get(id);
      target.onsubmit({ preventDefault() {}, target });
      await pause();
    },
    async timeout() {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach((t) => t.fn());
      await pause();
    },
  };
}

for (const [form, successText] of [
  ["help-form", /Request submitted/],
  ["tutor-form", /Tutor registration received/],
]) {
  test(`${form}: successful submission stays acknowledged when dashboard refresh fails`, async () => {
    const h = app();
    h.replies.tutoringSubmit = [{ id: "saved", status: "pending" }];
    h.replies.tutoringDashboard = [new Error("Network unavailable")];
    await h.submit(form);
    assert.match(h.get("message").textContent, successText);
    assert.match(h.get("message").textContent, /saved; do not submit it again/);
    assert.equal(h.get("mine").hidden, false);
    assert.equal(h.get(form).resetCount, 1);
    assert.equal(h.calls.filter((c) => c.method === "tutoringSubmit").length, 1);
  });

  test(`${form}: ambiguous submission timeout keeps the same retry ID and form contents`, async () => {
    const h = app();
    h.replies.tutoringSubmit = [noResponse, { id: "saved", status: "pending" }];
    h.replies.tutoringDashboard = [{ email: "student@henricostudents.org", role: "", records: [] }];
    await h.submit(form);
    await h.timeout();
    assert.equal(h.get(form).resetCount, 0);
    assert.doesNotMatch(h.get("message").textContent, successText);
    // A late response must not erase the form or silently mark an expired call complete.
    h.late[0].success({ id: "saved", status: "pending" });
    await pause();
    assert.equal(h.get(form).resetCount, 0);
    await h.submit(form);
    const submissions = h.calls.filter((c) => c.method === "tutoringSubmit");
    assert.equal(submissions[0].args[0].requestId, submissions[1].args[0].requestId);
    assert.equal(h.get(form).resetCount, 1);
    assert.match(h.get("message").textContent, successText);
  });
}

test("expired verification after saving preserves acknowledgement while hiding private sessions", async () => {
  const h = app();
  h.get("workspace").hidden = false;
  h.get("verification").hidden = true;
  h.get("my-list").append({ textContent: "private session" });
  h.replies.tutoringSubmit = [{ id: "saved", status: "pending" }];
  h.replies.tutoringDashboard = [new Error("Verification expired")];
  await h.submit("help-form");
  assert.match(h.get("message").textContent, /Request submitted/);
  assert.match(h.get("message").textContent, /Verify your school email again/);
  assert.equal(h.get("workspace").hidden, true);
  assert.equal(h.get("verification").hidden, false);
  assert.equal(h.get("my-list").children.length, 0);
});

test("course starts unselected and an empty choice cannot submit", async () => {
  const h = app();
  assert.equal(h.course.value, "");
  assert.equal(h.course.children[0].textContent, "Select a course");
  h.get("help-form").data.course = "";
  await h.submit("help-form");
  assert.match(h.get("message").textContent, /Select a course/);
  assert.equal(h.calls.length, 0);
});

test("students can add and remove preferred dates with a five-date limit and retain them after failed submission", async () => {
  const h = app();
  const dates = ["2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21"];
  for (const date of dates) {
    h.get("add-preferred-date").onclick();
    h.get("extra-preferred-dates").children.at(-1).querySelectorAll("*").find(e => e.tag === "input").value = date;
  }
  assert.equal(h.get("add-preferred-date").disabled, true);
  h.get("add-preferred-date").onclick();
  assert.equal(h.get("extra-preferred-dates").children.length, 4);
  h.get("extra-preferred-dates").children[1].querySelectorAll("*").find(e => e.textContent === "Remove date").onclick();
  assert.equal(h.get("add-preferred-date").disabled, false);
  h.replies.tutoringSubmit = [new Error("Network unavailable"), { id: "saved", status: "pending" }];
  h.replies.tutoringDashboard = [{ email: "student@henricostudents.org", role: "", records: [] }];
  await h.submit("help-form");
  const first = h.calls.find(c => c.method === "tutoringSubmit");
  assert.deepEqual(Array.from(first.args[0].dates), ["2026-10-15", "2026-10-16", "2026-10-20", "2026-10-21"]);
  assert.equal(h.get("extra-preferred-dates").children.filter(row => !row.removed).length, 3);
  await h.submit("help-form");
  assert.equal(h.get("extra-preferred-dates").children.length, 0);
  assert.equal(h.get("add-preferred-date").disabled, false);
});

test("blank extra dates block submission until completed or removed", async () => {
  const h = app();
  h.get("add-preferred-date").onclick();
  await h.submit("help-form");
  assert.equal(h.calls.length, 0);
  assert.match(h.get("message").textContent, /Fill in each preferred date or remove/);
});

test("new extra date inputs use the same school-year bounds as the first date", async () => {
  const h = app();
  await signIn(h, {
    email: "student@henricostudents.org", role: "", records: [], now: "2026-10-01T16:00:00Z",
    schoolYear: { firstDay: "2026-08-26", lastDay: "2027-06-04" },
  });
  h.get("add-preferred-date").onclick();
  const input = h.get("extra-preferred-dates").querySelectorAll("*").find(e => e.tag === "input");
  assert.equal(input.min, "2026-10-01");
  assert.equal(input.max, "2027-06-04");
});

test("active signups offer a change-request email without editing the reservation", async () => {
  const h = app();
  h.replies.tutoringSubmit = [{ id: "saved", status: "pending" }];
  h.replies.tutoringDashboard = [{
    email: "student@henricostudents.org", role: "", records: [{
      id: "saved", kind: "request", status: "pending", name: "Student One",
      email: "student@henricostudents.org", course: "AP Computer Science A",
      requestedDate: "2026-10-15", availability: ["Thursday|A lunch"], details: "Arrays"
    }]
  }];
  await h.submit("help-form");
  const link = h.get("my-list").querySelectorAll("*").find(e => e.textContent === "Request changes");
  assert.match(link.href, /^mailto:hcps-joshisr1@henricostudents.org\?/);
  assert.match(decodeURIComponent(link.href), /Signup: saved[\s\S]*Requested changes:/);
  assert.deepEqual(h.calls.map(c => c.method), ["tutoringSubmit", "tutoringDashboard"]);
});

async function signIn(h, model) {
  h.replies.verifyCode = [{ token: "verified-token" }];
  h.replies.tutoringDashboard = [model];
  await h.submit("check-code");
}
function session(overrides = {}) {
  return {
    id: "request-one", kind: "request", status: "approved", name: "Student One",
    email: "student@henricostudents.org", course: "AP Computer Science A",
    date: "2026-10-07", requestedDate: "2026-10-07", start: "11:55", end: "12:25",
    room: "SC2", tutorName: "Tutor One", tutorEmail: "tutor@henricostudents.org",
    availability: ["3:0"], details: "Loops", mail: [], inviteStatus: "sent", ...overrides,
  };
}

test("officers open directly in management without the student introduction", async () => {
  for (const role of ["owner", "manager", "viewer", ""]) {
    const h = app();
    await signIn(h, { email:"person@henricostudents.org", role, records:[] });
    assert.equal(h.get("organizer").hidden, !role);
    assert.equal(h.get("help").hidden, !!role);
    assert.equal(h.get("tutoring-intro").hidden, !!role);
    assert.equal(h.get("tutoring-steps").hidden, !!role);
    h.get("signout").onclick();
    assert.equal(h.get("tutoring-steps").hidden, false);
  }
});

test("admin rows keep reference and cancellation controls behind Details", async () => {
  const h = app(); h.get("filter").value = "attendance";
  await signIn(h, { email:"owner@henricostudents.org", role:"owner", now:"2026-10-07T16:25:00Z", records:[session()] });
  const row = h.get("admin-list").children[0];
  const details = row.children.find(e => e.tag === "details" && e.children[0].textContent === "Details");
  const task = row.children.find(e => e.tag === "details" && e.children[0].textContent === "Review & record attendance");
  assert.ok(details); assert.ok(task);
  assert.equal(details.open, undefined); assert.equal(task.open, undefined);
  assert.equal(row.children.some(e => e.tag === "a" || e.tag === "button"), false);
  assert.ok(details.querySelectorAll("*").some(e => e.textContent === "Cancel session"));
  assert.ok(details.querySelectorAll("*").some(e => e.textContent === "Email & invitation status"));
  assert.ok(task.querySelectorAll("*").some(e => e.textContent === "Record attendance"));
  assert.equal(task.querySelectorAll("*").some(e => e.textContent === "Cancel session"), false);
});

test("students see useful next steps while waiting for a match or invitation", async () => {
  const h = app();
  await signIn(h, {
    email: "student@henricostudents.org", role: "", records: [
      session({ status: "pending", start: "", end: "" }),
      session({ id: "request-two", inviteStatus: "pending" }),
    ],
  });
  const text = h.get("my-list").querySelectorAll("*").map(e => e.textContent).join("\n");
  assert.match(text, /Waiting for a match/);
  assert.match(text, /No session is booked yet/);
  assert.match(text, /invitation is not confirmed yet/);
  assert(!h.all.some(e => e.textContent === "Approve & send invitations"));
  assert.equal(h.get("admin-tab").hidden, true);
});

test("matching offers only tutors with an eligible course and shared availability", async () => {
  const h = app();
  h.get("filter").value = "pending";
  const tutor = {
    id: "eligible", kind: "tutor", status: "active", name: "Eligible Tutor",
    email: "eligible@henricostudents.org", courses: ["AP Computer Science A"],
    availability: ["3:0"], mail: [],
  };
  await signIn(h, {
    email: "owner@henricostudents.org", role: "owner", records: [
      session({ status: "pending" }), tutor,
      { ...tutor, id: "wrong-course", name: "Wrong Course", courses: ["Intro to Programming"] },
      { ...tutor, id: "wrong-time", name: "Wrong Time", availability: ["4:0"] },
      { ...tutor, id: "self", name: "Same Person", email: "student@henricostudents.org" },
    ],
  });
  const select = h.all.find(e => e.name === "tutorId");
  assert.deepEqual(select.children.map(e => e.value), ["eligible"]);
  assert.equal(select.children[0].textContent, "Eligible Tutor");
  const period = h.all.find(e => e.name === "period");
  assert.deepEqual(period.children.map(e => String(e.value)), ["0"]);
  assert.equal(period.children[0].textContent, "A lunch");
  assert(!h.all.some(e => e.name === "room"), "approval no longer asks the organizer to assign a room");
});

test("owner sees every preferred date and selecting a suggestion updates the final date and shared periods", async () => {
  const h = app();
  h.get("filter").value = "pending";
  await signIn(h, {
    email: "owner@henricostudents.org", role: "owner", now: "2026-10-01T16:00:00Z", records: [
      session({ status: "pending", date: undefined, start: undefined, end: undefined,
        requestedDates: ["2026-10-07", "2026-10-08"], availability: ["3:0", "4:1"] }),
      { id: "tutor", kind: "tutor", status: "active", name: "Tutor", email: "tutor@henricostudents.org",
        courses: ["AP Computer Science A"], availability: ["3:0", "4:1"], mail: [] },
    ],
  });
  const text = h.get("admin-list").querySelectorAll("*").map(e => e.textContent).join("\n");
  assert.match(text, /Preferred dates: 2026-10-07, 2026-10-08/);
  h.all.find(e => e.textContent === "Use 2026-10-08").onclick();
  assert.equal(h.all.find(e => e.name === "date").value, "2026-10-08");
  assert.deepEqual(h.all.find(e => e.name === "period").children.map(e => String(e.value)), ["1"]);
});

test("matched participants get a direct email link and meeting-place guidance without an assigned room", async () => {
  for (const [email, partner, label] of [
    ["student@henricostudents.org", "tutor@henricostudents.org", "Email tutor"],
    ["tutor@henricostudents.org", "student@henricostudents.org", "Email student"],
  ]) {
    const h = app();
    await signIn(h, { email, role: "", now: "2026-10-06T16:00:00Z", records: [session({ room: undefined })] });
    const nodes = h.get("my-list").querySelectorAll("*"), text = nodes.map(e => e.textContent).join("\n");
    assert.match(text, /Email each other to agree where to meet/);
    assert.doesNotMatch(text, /undefined|Previously recorded meeting place/);
    const contact = nodes.find(e => e.textContent === label + ": " + partner);
    assert.equal(contact.href, "mailto:" + partner + "?subject=CS%20tutoring%20on%202026-10-07");
  }
});

test("legacy room information stays visible on existing matched sessions", async () => {
  const h = app();
  await signIn(h, { email: "student@henricostudents.org", role: "", records: [session()] });
  const text = h.get("my-list").querySelectorAll("*").map(e => e.textContent).join("\n");
  assert.match(text, /Previously recorded meeting place: SC2/);
});

test("attendance controls appear only for ended sessions and pass actual minutes to the server", async () => {
  const h = app();
  h.get("filter").value = "attendance";
  const record = session(), model = {
    email: "owner@henricostudents.org", role: "owner", now: "2026-10-07T16:25:00Z", records: [record],
  };
  await signIn(h, model);
  const minutes = h.all.find(e => e.type === "number");
  assert.equal(minutes.max, "30");
  minutes.value = "20";
  h.all.find(e => e.textContent === "Record attendance").onclick();
  await pause();
  assert(h.all.some(e => /Record 20 minutes of tutoring/.test(e.textContent)));
  h.replies.tutoringClose = [{ status: "completed" }];
  h.replies.tutoringDashboard = [{ ...model, records: [{ ...record, status: "completed", hours: 1 / 3 }] }];
  h.all.find(e => e.textContent === "Confirm").onclick();
  await pause();
  const call = h.calls.find(c => c.method === "tutoringClose");
  assert.equal(call.args[2], "complete");
  assert.equal(call.args[3].minutes, 20);
  assert.match(h.get("message").textContent, /Attendance recorded/);
});

test("read-only officers and future sessions do not show attendance actions", async () => {
  for (const [role, now] of [["viewer", "2026-10-08T16:25:00Z"], ["owner", "2026-10-07T15:00:00Z"]]) {
    const h = app();
    h.get("filter").value = "approved";
    await signIn(h, { email: "owner@henricostudents.org", role, now, records: [session()] });
    assert(!h.all.some(e => e.textContent === "Record attendance"));
    assert(!h.all.some(e => e.textContent === "Not attended"));
  }
});

test("request form only offers courses supported by tutor registration and carries school-year bounds", async () => {
  const h = app();
  assert(!h.course.children.some(e => e.value === "Other"));
  await signIn(h, {
    email: "student@henricostudents.org", role: "", now: "2026-12-08T02:00:00Z", records: [],
    schoolYear: { firstDay: "2026-08-26", lastDay: "2027-06-04", closedDates: [] },
  });
  assert.equal(h.get("help-form").elements.date.min, "2026-12-07");
  assert.equal(h.get("help-form").elements.date.max, "2027-06-04");
});

test("expired invitations stay visible in delivery issues after the scheduled time", async () => {
  const h = app();
  h.get("filter").value = "delivery";
  await signIn(h, {
    email: "owner@henricostudents.org", role: "owner", now: "2026-10-08T16:25:00Z",
    records: [session({ inviteStatus: "expired" })],
  });
  assert.equal(h.get("count").textContent, "1 record");
  const text = h.get("admin-list").querySelectorAll("*").map(e => e.textContent).join("\n");
  assert.match(text, /expired invitation was not delivered/);
});

const authKey = "csw:verified-session:v1";
function savedAuth(overrides = {}) {
  return { token: "saved-verified-token", email: "student@henricostudents.org", expiresAt: Date.now() + 600000, ...overrides };
}
function authStorage(saved = savedAuth()) { return new Map([[authKey, JSON.stringify(saved)]]); }
const studentModel = () => ({ email: "student@henricostudents.org", role: "", records: [session()] });

test("refresh restores a saved token only after the server validates it without extending expiry", async () => {
  const saved = savedAuth(), storage = authStorage(saved);
  const h = app({ storage, replies: { tutoringDashboard: [noResponse] } });
  assert.equal(h.get("workspace").hidden, true);
  assert.equal(h.get("my-list").children.length, 0);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].method, "tutoringDashboard");
  assert.equal(h.calls[0].args[0], saved.token);
  h.late[0].success(studentModel()); await pause();
  assert.equal(h.get("workspace").hidden, false);
  assert.equal(h.get("verification").hidden, true);
  assert.equal(h.get("signed-in").textContent, saved.email);
  assert.deepEqual(JSON.parse(storage.get(authKey)), saved);
});

test("successful verification stores only token, email and the server's original expiry", async () => {
  const h = app(), expiry = Date.now() + 1800000;
  h.get("email").value = " STUDENT@henricostudents.org ";
  h.replies.verifyCode = [{ token: "new-token", email: "student@henricostudents.org", expiresAt: expiry, role: "owner" }];
  h.replies.tutoringDashboard = [studentModel()];
  await h.submit("check-code");
  assert.deepEqual(JSON.parse(h.storage.get(authKey)), { token: "new-token", email: "student@henricostudents.org", expiresAt: expiry });
  assert.equal(h.get("admin-tab").hidden, true, "role comes from the fresh dashboard, not cached login metadata");
});

test("old deployments get a fixed 30-minute fallback while blocked browser storage never breaks sign-in", async () => {
  for (const storageBlocked of [false, true]) {
    const h = app({ storageBlocked }), before = Date.now();
    h.get("email").value = " STUDENT@henricostudents.org ";
    await signIn(h, studentModel());
    assert.equal(h.get("workspace").hidden, false);
    if (storageBlocked) assert.equal(h.storage.size, 0);
    else {
      const saved = JSON.parse(h.storage.get(authKey));
      assert.equal(saved.email, "student@henricostudents.org");
      assert.ok(saved.expiresAt >= before + 1800000 && saved.expiresAt <= Date.now() + 1800000);
    }
  }
});

test("expired, malformed or implausible saved sessions are removed without a private request", async () => {
  for (const value of ["not-json", "null", JSON.stringify(savedAuth({ token: "" })),
    JSON.stringify(savedAuth({ token: "x".repeat(101) })), JSON.stringify(savedAuth({ email: "outside@example.org" })),
    JSON.stringify(savedAuth({ expiresAt: Date.now() - 1 })), JSON.stringify(savedAuth({ expiresAt: Date.now() + 7200000 }))]) {
    const h = app({ storage: new Map([[authKey, value]]) }); await pause();
    assert.equal(h.calls.length, 0);
    assert.equal(h.storage.has(authKey), false);
    assert.equal(h.get("workspace").hidden, true);
  }
});

test("early server expiry removes the saved session, while a network failure preserves it but hides all data", async () => {
  for (const expired of [true, false]) {
    const saved = savedAuth(), h = app({ storage: authStorage(saved), replies: {
      tutoringDashboard: [new Error(expired ? "Verification expired. Verify your school email again." : "Network unavailable")],
    } });
    await pause();
    assert.equal(h.storage.has(authKey), !expired);
    assert.equal(h.get("workspace").hidden, true);
    assert.equal(h.get("verification").hidden, false);
    assert.equal(h.get("my-list").children.length, 0);
    assert.equal(h.get("admin-list").children.length, 0);
  }
});

test("explicit sign-out clears private records, draft forms and saved auth despite a late restoration response", async () => {
  const h = app({ storage: authStorage(), replies: { tutoringDashboard: [noResponse] } });
  h.get("signout").onclick();
  assert.equal(h.storage.has(authKey), false);
  assert.equal(h.get("help-form").resetCount, 1);
  assert.equal(h.get("tutor-form").resetCount, 1);
  h.late[0].success(studentModel()); await pause();
  assert.equal(h.get("workspace").hidden, true);
  assert.equal(h.get("signed-in").textContent, "");
  assert.equal(h.get("my-list").children.length, 0);
  assert.equal(h.get("message").textContent, "Signed out.");
});

test("another embedded form signing out or switching identity hides this form without removing its new session", async () => {
  const h = app({ storage: authStorage(), replies: { tutoringDashboard: [studentModel()] } }); await pause();
  assert.equal(h.get("workspace").hidden, false);
  const newSession = savedAuth({ token: "another-token", email: "another@henricostudents.org" });
  h.storage.set(authKey, JSON.stringify(newSession));
  h.storageEvent({ key: authKey, newValue: JSON.stringify(newSession) });
  assert.equal(h.get("workspace").hidden, true);
  assert.equal(h.get("my-list").children.length, 0);
  assert.deepEqual(JSON.parse(h.storage.get(authKey)), newSession);
  assert.match(h.get("message").textContent, /Sign-in changed/);
});

test("switching accounts resets the previous account's unsent drafts", async () => {
  const h = app();
  await signIn(h, studentModel());
  const firstCount = h.get("help-form").resetCount;
  h.replies.verifyCode = [{ token: "second-token", email: "second@henricostudents.org", expiresAt: Date.now() + 1800000 }];
  h.replies.tutoringDashboard = [{ email: "second@henricostudents.org", role: "", records: [] }];
  await h.submit("check-code");
  assert.equal(h.get("help-form").resetCount, firstCount + 1);
  assert.equal(h.get("tutor-form").resetCount, firstCount + 1);
  assert.equal(h.get("signed-in").textContent, "second@henricostudents.org");
});

test("a new sign-in can finish after sign-out without an older restore response replacing it", async () => {
  const h = app({ storage: authStorage(), replies: { tutoringDashboard: [noResponse] } });
  h.get("signout").onclick();
  h.get("email").value = "second@henricostudents.org";
  h.replies.verifyCode = [{ token: "second-token", email: "second@henricostudents.org", expiresAt: Date.now() + 1800000 }];
  h.replies.tutoringDashboard = [{ email: "second@henricostudents.org", role: "", records: [] }];
  await h.submit("check-code");
  assert.equal(h.get("signed-in").textContent, "second@henricostudents.org");
  h.late[0].success(studentModel()); await pause();
  assert.equal(h.get("signed-in").textContent, "second@henricostudents.org");
  assert.equal(h.get("workspace").hidden, false);
  assert.equal(JSON.parse(h.storage.get(authKey)).token, "second-token");
});

function feedbackModel(email = "student@henricostudents.org", changes = {}, role = "") {
  return { email, role, now: "2026-10-07T16:25:00Z", records: [session({
    feedback: { mine: null, studentSubmitted: false, tutorSubmitted: false, status: "none" }, ...changes,
  })] };
}
function feedbackForm(h) {
  return h.get("my-list").querySelectorAll("*").find(e => e.tag === "form" && e.dataset.sessionFeedback);
}
function feedbackFields(form) {
  return Object.fromEntries(form.querySelectorAll("*").filter(e => e.name).map(e => [e.name, e]));
}
function fillFeedback(form, attended = "yes") {
  const fields = feedbackFields(form);
  fields.attended.value = attended; fields.attended.onchange();
  fields.minutes.value = "20"; fields.rating.value = "4";
  fields.covered.value = "Tracing loops"; fields.notes.value = "More practice next time.";
  return fields;
}
async function submitFeedback(form) { form.onsubmit({ preventDefault() {} }); await pause(); }
const ownFeedback = { attended: true, minutes: 20, rating: 4, covered: "Tracing loops", notes: "More practice next time." };

test("both tutoring participants can submit a post-session form without recording official attendance", async () => {
  for (const email of ["student@henricostudents.org", "tutor@henricostudents.org"]) {
    const h = app(); await signIn(h, feedbackModel(email));
    const form = feedbackForm(h); assert.ok(form);
    assert.equal(h.calls.some(c => c.method === "tutoringSubmitFeedback"), false, "sign-in must not submit");
    const fields = fillFeedback(form);
    assert.equal(fields.minutes.max, "30"); assert.equal(fields.covered.required, true);
    h.replies.tutoringSubmitFeedback = [{ saved: true }];
    h.replies.tutoringDashboard = [feedbackModel(email, { feedback: { mine: ownFeedback, status: "waiting", studentSubmitted: email.startsWith("student"), tutorSubmitted: email.startsWith("tutor") } })];
    await submitFeedback(form);
    const request = h.calls.find(c => c.method === "tutoringSubmitFeedback").args[0];
    assert.deepEqual(JSON.parse(JSON.stringify(request)), { token: "verified-token", id: "request-one", ...ownFeedback });
    assert.equal(h.calls.some(c => c.method === "tutoringClose"), false);
    assert.equal(feedbackForm(h), undefined);
    assert.match(h.get("message").textContent, /Post-session form saved/);
    const text = h.get("my-list").querySelectorAll("*").map(e => e.textContent).join("\n");
    assert.match(text, /Your saved response/); assert.match(text, /20 minutes/);
    assert.match(text, /other response is still needed/);
  }
});

test("a missed session hides attended questions and sends zero minutes without stale rating or topics", async () => {
  const h = app(); await signIn(h, feedbackModel());
  const form = feedbackForm(h), fields = fillFeedback(form, "no");
  for (const field of [fields.minutes, fields.rating, fields.covered]) {
    assert.equal(field.disabled, true); assert.equal(field.required, false); assert.equal(field.parentElement.hidden, true);
  }
  h.replies.tutoringSubmitFeedback = [{ saved: true }];
  h.replies.tutoringDashboard = [feedbackModel(undefined, { feedback: { mine: { attended: false, minutes: 0, notes: "More practice next time." }, status: "waiting" } })];
  await submitFeedback(form);
  const request = h.calls.find(c => c.method === "tutoringSubmitFeedback").args[0];
  assert.equal(request.attended, false); assert.equal(request.minutes, 0); assert.equal(request.rating, null); assert.equal(request.covered, "");
  assert.match(h.get("my-list").querySelectorAll("*").map(e => e.textContent).join("\n"), /Session did not happen/);
});

test("post-session forms reject incomplete answers and time outside the scheduled duration", async () => {
  const h = app(); await signIn(h, feedbackModel());
  const form = feedbackForm(h), fields = feedbackFields(form);
  await submitFeedback(form); assert.match(h.get("message").textContent, /whether the session happened/);
  fillFeedback(form);
  for (const minutes of ["", "0", "31", "1.5"]) {
    fields.minutes.value = minutes; await submitFeedback(form);
    assert.match(h.get("message").textContent, /minutes actually tutored/);
  }
  fields.minutes.value = "20"; fields.rating.value = ""; await submitFeedback(form);
  assert.match(h.get("message").textContent, /Choose a rating/);
  fields.rating.value = "4"; fields.covered.value = " "; await submitFeedback(form);
  assert.match(h.get("message").textContent, /describe what you worked on/);
  fields.covered.value = "Loops"; fields.notes.value = "x".repeat(501); await submitFeedback(form);
  assert.match(h.get("message").textContent, /500 characters/);
  assert.equal(h.calls.some(c => c.method === "tutoringSubmitFeedback"), false);
});

test("future, pending, cancelled, unrelated and legacy sessions do not expose a form", async () => {
  for (const changes of [{ date: "2026-10-08" }, { status: "pending" }, { status: "cancelled" }, { feedback: undefined }]) {
    const h = app(); await signIn(h, feedbackModel(undefined, changes));
    assert.equal(feedbackForm(h), undefined);
  }
  for (const role of ["", "owner", "manager", "viewer"]) {
    const h = app(); await signIn(h, feedbackModel("unrelated@henricostudents.org", {}, role));
    assert.equal(feedbackForm(h), undefined);
    assert.equal(h.get("admin-list").querySelectorAll("*").some(e => e.dataset.sessionFeedback), false);
  }
  for (const status of ["completed", "not-attended"]) {
    const h = app(); await signIn(h, feedbackModel(undefined, { status })); assert.ok(feedbackForm(h));
  }
});

test("attendance managers can compare private forms, while viewers see only confirmation status", async () => {
  const reports = [{ role: "student", ...ownFeedback, notes: "Student private note" },
    { role: "tutor", ...ownFeedback, minutes: 25, notes: "Tutor private note" }];
  for (const role of ["owner", "manager", "viewer"]) {
    const h = app(); h.get("filter").value = "attendance";
    await signIn(h, feedbackModel("officer@henricostudents.org", { feedback: { status: "disputed", reports } }, role));
    const nodes = h.get("admin-list").querySelectorAll("*"), text = nodes.map(e => e.textContent).join("\n");
    assert.match(text, /two responses differ/);
    if (role === "viewer") assert.doesNotMatch(text, /private note|Student response|Tutor response/);
    else {
      assert.match(text, /Student private note/); assert.match(text, /Tutor private note/);
      assert.ok(nodes.findIndex(e => e.textContent === "Post-session form") < nodes.findIndex(e => e.textContent === "Record attendance"));
    }
  }
  const h = app(); await signIn(h, feedbackModel(undefined, { feedback: { mine: ownFeedback, status: "confirmed", reports } }));
  const text = h.get("my-list").querySelectorAll("*").map(e => e.textContent).join("\n");
  assert.doesNotMatch(text, /Student private note|Tutor private note/);
  assert.match(text, /same attendance and time/); assert.match(text, /organizer still needs to record attendance/);
});

test("failed form saves retain answers and successful saves remain acknowledged if refresh fails", async () => {
  const h = app(); await signIn(h, feedbackModel());
  const form = feedbackForm(h), fields = fillFeedback(form);
  h.replies.tutoringSubmitFeedback = [new Error("Connection lost"), { saved: true }];
  await submitFeedback(form);
  assert.equal(feedbackForm(h), form); assert.equal(fields.covered.value, "Tracing loops");
  assert.match(h.get("message").textContent, /Connection lost/);
  h.replies.tutoringDashboard = [new Error("Network unavailable")];
  await submitFeedback(form);
  assert.equal(feedbackForm(h), undefined);
  assert.match(h.get("message").textContent, /Post-session form saved/);
  assert.match(h.get("message").textContent, /do not submit it again/);
  const requests = h.calls.filter(c => c.method === "tutoringSubmitFeedback");
  assert.deepEqual(requests[0].args[0], requests[1].args[0]);
});

test("account switching during a post-session save cannot restore private answers or show an old success", async () => {
  const h = app(); await signIn(h, feedbackModel());
  const form = feedbackForm(h); fillFeedback(form);
  h.replies.tutoringSubmitFeedback = [noResponse]; await submitFeedback(form);
  const replacement = savedAuth({ token: "other-token", email: "other@henricostudents.org" });
  h.storage.set(authKey, JSON.stringify(replacement));
  h.storageEvent({ key: authKey, newValue: JSON.stringify(replacement) });
  h.late[0].success({ saved: true }); await pause();
  assert.equal(h.get("my-list").children.length, 0); assert.equal(h.get("workspace").hidden, true);
  assert.doesNotMatch(h.get("message").textContent, /Post-session form saved/);
  assert.deepEqual(JSON.parse(h.storage.get(authKey)), replacement);
  assert.equal(h.calls.filter(c => c.method === "tutoringDashboard").length, 1);
});
