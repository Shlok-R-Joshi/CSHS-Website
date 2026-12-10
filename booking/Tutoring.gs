// Uses the same verified school identities and officer roles as CS Wednesdays.
// Tutoring records and invitations never appear on the public calendar.
var TUTORING_COURSES = [
  "AP Computer Science Principles",
  "AP Computer Science A",
  "Application Development",
  "Intro to Programming",
];
var TUTORING_PERIODS = ["A lunch", "B lunch", "Before school", "After school"];

function tutoringRead_(id) {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(String(id || "")))
    throw new Error("Invalid record.");
  return JSON.parse(
    PropertiesService.getScriptProperties().getProperty("tutoring:" + id) ||
      "null",
  );
}
function tutoringSave_(record) {
  // Recipient details already live on the session. Repeating long names and
  // addresses in every queued email can exceed the per-property limit later,
  // after a valid request has already been approved. Compact older jobs too.
  Object.keys(record.mail || {}).forEach(function (key) {
    var job = record.mail[key];
    if (!job.recipient && job.to === record.email && job.name === record.name)
      job.recipient = "requester";
    else if (!job.recipient && record.tutorEmail &&
             job.to === record.tutorEmail && job.name === record.tutorName)
      job.recipient = "tutor";
    if (job.recipient) {
      delete job.to;
      delete job.name;
    }
  });
  tutoringStore_("tutoring:" + record.id, record);
}
function tutoringStore_(key, record) {
  var props = PropertiesService.getScriptProperties(),
    value = JSON.stringify(record);
  var all = props.getProperties();
  // Conservative UTF-8 estimate leaves room for the existing booking service.
  all[key] = value;
  var size = Object.keys(all).reduce(function (total, k) {
    return total + 3 * (k.length + all[k].length);
  }, 0);
  var bytes = encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, "x").length;
  if (bytes > 8500 || size > 450000)
    throw new Error(
      "Tutoring storage is nearly full. Contact the organizer to archive old records.",
    );
  props.setProperty(key, value);
}
function tutoringRecords_() {
  var all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all)
    .filter(function (key) {
      return key.indexOf("tutoring:") === 0;
    })
    .map(function (key) {
      return JSON.parse(all[key]);
    });
}
function tutoringAvailability_(values) {
  if (!Array.isArray(values) || !values.length || values.length > 20)
    throw new Error("Choose your available days and times.");
  return values.filter(function (value, index) {
    if (!/^[1-5]:[0-3]$/.test(value))
      throw new Error("Choose valid availability.");
    return values.indexOf(value) === index;
  });
}
function tutoringCourse_(value) {
  var course = clean_(value, "course", 80);
  if (TUTORING_COURSES.indexOf(course) < 0)
    throw new Error("Choose one of the listed courses. Email the organizer for other subjects.");
  return course;
}
function tutoringDay_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")))
    throw new Error("Choose a valid date.");
  var day = new Date(date + "T12:00:00Z");
  if (
    !isFinite(day) ||
    day.toISOString().slice(0, 10) !== date ||
    day.getUTCDay() < 1 ||
    day.getUTCDay() > 5 ||
    date < dateKey_(new Date()) ||
    date < CSW_SCHEDULE.firstDay ||
    date > CSW_SCHEDULE.lastDay ||
    CSW_SCHEDULE.closed[date]
  )
    throw new Error(
      "Choose a future school weekday in the current school year.",
    );
  return day.getUTCDay();
}
function tutoringPreferredDates_(values, availability) {
  if (!Array.isArray(values) || !values.length || values.length > 5)
    throw new Error("Choose one to five preferred dates.");
  var dates = [];
  values.forEach(function (date) {
    var day = tutoringDay_(date);
    if (!availability.some(function (slot) { return Number(slot.split(":")[0]) === day; }))
      throw new Error("Every preferred date must match a day in your weekly availability.");
    if (dates.indexOf(date) < 0) dates.push(date);
  });
  return dates;
}
function tutoringRequestedDates_(r) {
  return Array.isArray(r.requestedDates) && r.requestedDates.length
    ? r.requestedDates : r.requestedDate ? [r.requestedDate] : [];
}
function tutoringQueue_(r, key, to, name, subject, body) {
  r.mail = r.mail || {};
  if (!r.mail[key])
    r.mail[key] = {
      to: to,
      name: name,
      subject: subject,
      body: body === tutoringDetails_(r) ? "$details" : body,
      status: "pending",
    };
}
function tutoringNote_(r, action) {
  tutoringQueue_(
    r,
    "organizer-" + r.revision,
    organizerEmail_(),
    "Shlok",
    action,
    r.name +
      " (" +
      r.email +
      ")\n" +
      (r.course || r.courses.join(", ")) +
      (r.kind === "request" ? "\n" + (r.date ? "Session date: " + r.date : "Preferred dates: " + tutoringRequestedDates_(r).join(", ")) : "") +
      "\n\nOpen the tutoring dashboard: " +
      (typeof ScriptApp !== "undefined" && ScriptApp.getService
        ? ScriptApp.getService().getUrl() + "?view=tutoring"
        : config_().siteUrl.replace(/\/html\/.*$/, "") + "/html/tutoring.html"),
  );
}
function tutoringSubmit(input) {
  input = input || {};
  return locked_(function () {
    var email = identity_(input.token),
      records = tutoringRecords_();
    if (!/^[a-zA-Z0-9-]{20,80}$/.test(String(input.requestId || "")))
      throw new Error("Refresh the page and try again.");
    var previous = records.filter(function (r) {
      return r.email === email && r.requestId === input.requestId;
    })[0];
    if (previous) return { id: previous.id, status: previous.status };
    if (["tutor", "request"].indexOf(input.kind) < 0)
      throw new Error("Choose tutor registration or a help request.");
    if (records.length >= 200)
      throw new Error(
        "Please contact the organizer; tutoring storage needs archiving.",
      );
    if (
      input.kind === "tutor" &&
      records.some(function (r) {
        return r.kind === "tutor" && r.email === email && r.status === "active";
      })
    )
      throw new Error(
        "You are already registered. Email the organizer to update your availability.",
      );
    if (
      input.kind === "request" &&
      records.filter(function (r) {
        return (
          r.kind === "request" &&
          r.email === email &&
          (r.status === "pending" ||
            (r.status === "approved" && at_(r.date, r.end) > new Date()))
        );
      }).length >= 2
    )
      throw new Error(
        "You can have two open tutoring requests. Contact the organizer for changes.",
      );
    var r = {
      id: Utilities.getUuid(),
      requestId: input.requestId,
      kind: input.kind,
      email: email,
      name: clean_(input.name, "first and last name", 100),
      availability: tutoringAvailability_(input.availability),
      status: input.kind === "tutor" ? "active" : "pending",
      revision: 1,
      createdAt: new Date().toISOString(),
      mail: {},
    };
    if (r.kind === "tutor") {
      if (input.completed !== true)
        throw new Error(
          "Confirm you have already taken the courses you want to tutor.",
        );
      if (
        !Array.isArray(input.courses) ||
        !input.courses.length ||
        input.courses.length > 5
      )
        throw new Error("Choose one to five courses.");
      r.courses = input.courses
        .map(tutoringCourse_)
        .filter(function (c, i, list) {
          return list.indexOf(c) === i;
        });
    } else {
      r.course = tutoringCourse_(input.course);
      r.details = clean_(input.details, "topics or questions", 1000, true);
      r.requestedDates = tutoringPreferredDates_(input.dates === undefined ? [input.date] : input.dates, r.availability);
      r.requestedDate = r.requestedDates[0]; // Retain compatibility with older records and clients.
    }
    tutoringQueue_(
      r,
      "receipt",
      email,
      r.name,
      r.kind === "tutor"
        ? "Tutor registration received"
        : "Tutoring request received",
      r.kind === "tutor"
        ? "You are registered to tutor " +
            r.courses.join(", ") +
            ". Matching depends on demand. Tutors earn 1 service point per hour."
        : "Your request for " +
            r.course +
            " has been submitted. Preferred " +
            (r.requestedDates.length === 1 ? "date: " : "dates: ") +
            r.requestedDates.join(", ") +
            ". These are options for one session. It is awaiting a tutor match and organizer approval. No session is booked yet.",
    );
    tutoringNote_(
      r,
      r.kind === "tutor" ? "New tutor registration" : "New tutoring request",
    );
    tutoringSave_(r);
    tutoringDeliver_(r);
    return { id: r.id, status: r.status };
  });
}
function tutoringDashboard(token) {
  var email = identity_(token),
    role = dashboardRole_(email);
  return {
    role: role,
    email: email,
    courses: TUTORING_COURSES,
    schoolYear: {
      firstDay: CSW_SCHEDULE.firstDay,
      lastDay: CSW_SCHEDULE.lastDay,
      closedDates: Object.keys(CSW_SCHEDULE.closed),
    },
    now: new Date().toISOString(),
    records: tutoringRecords_()
      .filter(function (r) {
        return role || r.email === email || r.tutorEmail === email;
      })
      .map(function (r) {
        var copy = JSON.parse(JSON.stringify(r));
        delete copy.requestId;
        // Delivery metadata is useful to officers, but message bodies can contain third-party details.
        copy.mail = role
          ? Object.keys(r.mail || {}).map(function (key) {
              return { label: key, status: r.mail[key].status };
            })
          : [];
        if (r.kind === "request") copy.feedback = tutoringFeedbackStatus_(r, email, role);
        return copy;
      }),
  };
}
function tutoringFeedbackStatus_(r, email, role) {
  var props = PropertiesService.getScriptProperties();
  var reports = ["student", "tutor"].map(function (person) {
    var report = JSON.parse(props.getProperty("tutoring-feedback:" + r.id + ":" + person) || "null");
    // A changed participant must never inherit the previous person's private answers.
    if (!report || report.email !== (person === "student" ? r.email : r.tutorEmail)) return null;
    return { role: person, attended: report.attended, minutes: report.minutes, rating: report.rating,
      covered: report.covered, notes: report.notes, submittedAt: report.submittedAt };
  });
  var student = reports[0], tutor = reports[1];
  var result = {
    mine: email === r.email ? student : email === r.tutorEmail ? tutor : null,
    studentSubmitted: !!student, tutorSubmitted: !!tutor,
    status: student && tutor
      ? (student.attended === tutor.attended && student.minutes === tutor.minutes ? "confirmed" : "disputed")
      : student || tutor ? "waiting" : "none"
  };
  if (role === "owner" || role === "manager") result.reports = reports.filter(function (report) { return !!report; });
  return result;
}
function tutoringSubmitFeedback(input) {
  input = input || {};
  return locked_(function () {
    var email = identity_(input.token), r = tutoringRead_(input.id);
    if (!r || r.kind !== "request" || [r.email, r.tutorEmail].indexOf(email) < 0 ||
        ["approved", "completed", "not-attended"].indexOf(r.status) < 0)
      throw new Error("This session is not available for your account.");
    if (!r.date || !r.start || !r.end || at_(r.date, r.end).getTime() > Date.now())
      throw new Error("The post-session form opens after the session ends.");
    var duration = (at_(r.date, r.end) - at_(r.date, r.start)) / 60000;
    if (typeof input.attended !== "boolean") throw new Error("Choose whether the session happened.");
    if (typeof input.minutes !== "number" || !isFinite(input.minutes) || input.minutes % 1 !== 0 ||
        !isFinite(duration) || duration <= 0 || input.minutes > duration ||
        (input.attended ? input.minutes < 1 : input.minutes !== 0))
      throw new Error("Enter the minutes actually tutored, up to the scheduled duration. Use 0 for a missed session.");
    if (input.attended && (typeof input.rating !== "number" || input.rating % 1 !== 0 || input.rating < 1 || input.rating > 5))
      throw new Error("Choose a session rating from 1 to 5.");
    if (!input.attended && ((input.rating !== undefined && input.rating !== null) || (input.covered !== undefined && input.covered !== "")))
      throw new Error("Leave the rating and topics empty for a missed session.");
    if (input.attended && typeof input.covered !== "string") throw new Error("Describe what you worked on.");
    if (input.notes !== undefined && typeof input.notes !== "string") throw new Error("Enter a valid comment.");
    var person = email === r.email ? "student" : "tutor";
    var answer = { role: person, attended: input.attended, minutes: input.minutes,
      rating: input.attended ? input.rating : null,
      covered: input.attended ? clean_(input.covered, "topics covered", 500, true) : "",
      notes: String(input.notes || "").trim() ? clean_(input.notes, "comment", 500, true) : "" };
    var key = "tutoring-feedback:" + r.id + ":" + person;
    var prior = JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || "null");
    if (prior) {
      if (prior.email !== email || !Object.keys(answer).every(function (field) { return prior[field] === answer[field]; }))
        throw new Error("You already submitted this session form. Contact the organizer for changes.");
      return { saved: true };
    }
    answer.email = email;
    answer.submittedAt = new Date().toISOString();
    tutoringStore_(key, answer);
    return { saved: true };
  });
}
function tutoringApprove(input) {
  input = input || {};
  return locked_(function () {
    calendarOwner_(input.token);
    var r = tutoringRead_(input.id),
      tutor = tutoringRead_(input.tutorId);
    if (!r || r.kind !== "request") throw new Error("Request not found.");
    if (r.status === "approved") {
      // Only an identical approval is a retry; changed details must not appear to have saved.
      if (r.tutorId !== input.tutorId || r.date !== input.date ||
          String(r.period) !== String(input.period) || r.start !== input.start ||
          r.end !== input.end ||
          (r.room && input.room !== undefined && r.room !== String(input.room || "").trim()))
        throw new Error("This session is already approved with different details. Refresh the dashboard; cancel it before arranging a replacement.");
      return { status: r.status, invitation: r.inviteStatus };
    }
    if (r.status !== "pending")
      throw new Error("This request is no longer pending.");
    if (
      !tutor ||
      tutor.kind !== "tutor" ||
      tutor.status !== "active" ||
      tutor.email === r.email ||
      tutor.courses.indexOf(r.course) < 0
    )
      throw new Error(
        "Choose an active tutor who has taken this course (not the requesting student).",
      );
    var day = tutoringDay_(input.date),
      period = String(input.period),
      slot = day + ":" + period;
    if (
      !/^[0-3]$/.test(period) ||
      r.availability.indexOf(slot) < 0 ||
      tutor.availability.indexOf(slot) < 0
    )
      throw new Error("Both people must be available for this day and period.");
    if (input.schoolDayConfirmed !== true)
      throw new Error(
        "Confirm the school day and bell times before approving.",
      );
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.start || "") ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.end || "")
    )
      throw new Error("Enter valid start and end times.");
    var start = at_(input.date, input.start),
      end = at_(input.date, input.end);
    if (start <= new Date() || end <= start || end - start > 7200000)
      throw new Error("Choose a future session lasting up to two hours.");
    var conflict = tutoringRecords_().some(function (other) {
      return (
        other.kind === "request" &&
        other.status === "approved" &&
        other.id !== r.id &&
        other.date === input.date &&
        at_(other.date, other.start) < end &&
        at_(other.date, other.end) > start &&
        [other.email, other.tutorEmail].some(function (person) {
          return person === r.email || person === tutor.email;
        })
      );
    });
    // Also protect participants with approved CS Wednesday presentations.
    var c = config_();
    if (!conflict)
      conflict = dates_().some(function (date) {
        var b = record_(date);
        return (
          b &&
          b.status === "booked" &&
          (typeof presenterEmails_ === "function" ? presenterEmails_(b) : [b.email]).some(function (email) {
            return email === r.email || email === tutor.email;
          }) &&
          at_(date, c.start) < end &&
          at_(date, c.end) > start
        );
      });
    if (conflict)
      throw new Error("A participant already has a session at this time.");
    privateCalendar_(c.inviteCalendarId); // Fail closed if the invitation calendar is public.
    r.status = "approved";
    r.revision++;
    r.tutorId = tutor.id;
    r.tutorName = tutor.name;
    r.tutorEmail = tutor.email;
    r.date = input.date;
    r.period = Number(period);
    r.start = input.start;
    r.end = input.end;
    // New matches leave the meeting place to the participants. Old approved
    // records keep their recorded room and remain readable/retryable.
    delete r.room;
    r.calendarId = c.inviteCalendarId;
    r.inviteStatus = "pending";
    r.approvedAt = new Date().toISOString();
    r.mail.receipt.status =
      r.mail.receipt.status === "pending" ? "skipped" : r.mail.receipt.status;
    [
      { email: r.email, name: r.name },
      { email: r.tutorEmail, name: r.tutorName },
    ].forEach(function (person, i) {
      tutoringQueue_(
        r,
        "approval-" + i,
        person.email,
        person.name,
        "Tutoring session approved",
        tutoringDetails_(r),
      );
    });
    tutoringNote_(r, "Tutoring session approved");
    tutoringSave_(r); // Persist before contacting Calendar or sending approval emails.
    tutoringDeliver_(r);
    return { status: r.status, invitation: r.inviteStatus };
  });
}
function tutoringDetails_(r) {
  return (
    r.course +
    "\nDate: " +
    r.date +
    "\nTime: " +
    r.start +
    "–" +
    r.end +
    " Eastern\n" +
    (r.room ? "Previously recorded meeting place: " + r.room + "\n" : "") +
    "Meeting place: email each other to agree where to meet before the session." +
    "\nStudent: " +
    r.name + " (" + r.email + ")" +
    "\nTutor: " +
    r.tutorName + " (" + r.tutorEmail + ")" +
    "\n\nTopics:\n" +
    r.details
  );
}
function tutoringClose(token, id, action, attendance) {
  return locked_(function () {
    dashboardIdentity_(token, true);
    var r = tutoringRead_(id);
    if (!r) throw new Error("Record not found.");
    if (["cancel", "complete", "deactivate", "not-attended"].indexOf(action) < 0)
      throw new Error("Unknown action.");
    var target =
      action === "complete"
        ? "completed"
        : action === "not-attended"
          ? "not-attended"
        : action === "deactivate"
          ? "inactive"
          : "cancelled";
    if (r.status === target) return { status: r.status };
    if (
      action === "deactivate"
        ? r.kind !== "tutor" || r.status !== "active"
        : r.kind !== "request" || ["pending", "approved"].indexOf(r.status) < 0
    )
      throw new Error("This action is not available.");
    if (
      (action === "complete" || action === "not-attended") &&
      (r.status !== "approved" || at_(r.date, r.end) > new Date())
    )
      throw new Error("Only mark attendance after the approved session ends.");
    var scheduledMinutes, actualMinutes;
    if (action === "complete" || action === "not-attended") {
      scheduledMinutes = (at_(r.date, r.end) - at_(r.date, r.start)) / 60000;
      actualMinutes = action === "not-attended" ? 0
        : attendance && attendance.minutes !== undefined ? Number(attendance.minutes) : scheduledMinutes;
      if (!isFinite(actualMinutes) || actualMinutes % 1 !== 0 ||
          (action === "complete" && actualMinutes < 1) || actualMinutes > scheduledMinutes)
        throw new Error("Enter the minutes actually tutored, from 1 to " + scheduledMinutes + ". Use Not attended for a missed session.");
    }
    r.status = target;
    r.revision++;
    if (target === "completed" || target === "not-attended") {
      r.scheduledMinutes = scheduledMinutes;
      r.actualMinutes = actualMinutes;
      r.hours = actualMinutes / 60;
      r.completedBy = identity_(token); // Attendance record only; points are not submitted automatically.
      r.completedAt = new Date().toISOString();
    }
    if (target === "cancelled" && r.calendarId) r.inviteStatus = "pending";
    Object.keys(r.mail || {}).forEach(function (key) {
      if (r.mail[key].status === "pending" && !key.startsWith("organizer-"))
        r.mail[key].status = "skipped";
    });
    if (target !== "completed" && target !== "not-attended") {
      tutoringQueue_(
        r,
        "closed-student",
        r.email,
        r.name,
        r.kind === "tutor"
          ? "Tutor registration closed"
          : "Tutoring request cancelled",
        r.kind === "tutor"
          ? "Your tutor registration is no longer accepting new matches. Existing sessions are unchanged."
          : "Your tutoring request for " +
              r.course +
              " has been cancelled by the organizer.",
      );
      if (r.tutorEmail)
        tutoringQueue_(
          r,
          "closed-tutor",
          r.tutorEmail,
          r.tutorName,
          "Tutoring session cancelled",
          tutoringDetails_(r),
        );
    }
    tutoringNote_(r, "Tutoring: " + target);
    tutoringSave_(r);
    tutoringDeliver_(r);
    return { status: r.status };
  });
}
function tutoringInvite_(r) {
  if (!r.calendarId || r.inviteStatus !== "pending") return;
  privateCalendar_(r.calendarId);
  var id = "a7" + r.id.replace(/-/g, "").toLowerCase(),
    event;
  try {
    event = Calendar.Events.get(r.calendarId, id);
  } catch (e) {
    if (!missingEvent_(e)) throw e;
  }
  if (r.status === "cancelled") {
    if (event && event.status !== "cancelled")
      Calendar.Events.remove(r.calendarId, id, { sendUpdates: "all" });
  } else if (r.status === "approved") {
    if (at_(r.date, r.start) <= new Date()) {
      r.inviteStatus = "expired";
      return;
    }
    if (event && event.status === "cancelled")
      throw new Error(
        "Invitation was deleted. Cancel and arrange a new session.",
      );
    if (!event)
      event = Calendar.Events.insert(
        {
          id: id,
          summary: "CS Tutoring: " + r.course,
          location: r.room || "",
          description:
            tutoringDetails_(r) + "\n\nChanges: email " + organizerEmail_(),
          visibility: "private",
          start: {
            dateTime: at_(r.date, r.start).toISOString(),
            timeZone: CSW_SCHEDULE.timezone,
          },
          end: {
            dateTime: at_(r.date, r.end).toISOString(),
            timeZone: CSW_SCHEDULE.timezone,
          },
          attendees: [r.email, r.tutorEmail].filter(function (email, i, list) {
            return list.indexOf(email) === i;
          }).map(function (email) { return { email: email }; }),
          guestsCanModify: false,
          guestsCanInviteOthers: false,
          guestsCanSeeOtherGuests: false,
          reminders: { useDefault: false },
        },
        r.calendarId,
        { sendUpdates: "all" },
      );
    r.calendarLink = event.htmlLink || "";
    if (!r.calendarLink) throw new Error("Calendar link unavailable.");
  }
  r.inviteStatus = "sent";
}
function tutoringDeliver_(r) {
  try {
    tutoringInvite_(r);
  } catch (e) {
    r.inviteStatus = "pending";
  }
  tutoringSave_(r);
  Object.keys(r.mail || {}).forEach(function (key) {
    var job = r.mail[key];
    if (job.status !== "pending" || MailApp.getRemainingDailyQuota() < 1)
      return;
    if (key.startsWith("approval-") || key.startsWith("reminder-")) {
      if (r.status !== "approved" || at_(r.date, r.start) <= new Date()) {
        job.status = "skipped";
        tutoringSave_(r);
        return;
      }
      if (r.inviteStatus !== "sent") return;
    }
    job.status = "sending";
    tutoringSave_(r);
    var person = job.recipient === "requester"
      ? { email: r.email, name: r.name }
      : job.recipient === "tutor"
        ? { email: r.tutorEmail, name: r.tutorName }
        : { email: job.to, name: job.name };
    try {
      MailApp.sendEmail({
        to: person.email,
        replyTo: organizerEmail_(),
        name: "CSHS Tutoring",
        subject: "CSHS — " + job.subject,
        body:
          "Dear " +
          person.name +
          ",\n\n" +
          (job.body === "$details" ? tutoringDetails_(r) : job.body) +
          (key.startsWith("approval-") || key.startsWith("reminder-")
            ? "\n\nCalendar invitation: " + r.calendarLink
            : "") +
          "\n\nChanges or cancellation: email " +
          organizerEmail_() +
          ".\n\nBest regards,\nShlok Joshi",
      });
      job.status = "sent";
    } catch (e) {
      job.status = "unknown";
    } // MailApp cannot safely deduplicate an uncertain send.
    tutoringSave_(r);
  });
}
// Editor-installed trigger, every 15 minutes. No public unauthenticated send endpoint.
function runTutoringReminders_() {
  locked_(function () {
    tutoringRecords_().forEach(function (r) {
      if (r.status === "approved")
        [24, 1].forEach(function (hours) {
          var due = at_(r.date, r.start).getTime() - hours * 3600000;
          if (
            Date.now() >= due &&
            Date.now() < due + 1800000 &&
            new Date(r.approvedAt).getTime() <= due
          ) {
            [
              { email: r.email, name: r.name },
              { email: r.tutorEmail, name: r.tutorName },
            ].forEach(function (person, i) {
              tutoringQueue_(
                r,
                "reminder-" + hours + "-" + i,
                person.email,
                person.name,
                "Tutoring reminder",
                tutoringDetails_(r),
              );
            });
          }
        });
      tutoringDeliver_(r);
    });
  });
}
