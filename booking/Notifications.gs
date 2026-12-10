/** Private calendar invitations and direct emails. All helpers are editor-only. */
// Submission receipt is separate from the approval email and never creates an invitation.
function queueSubmissionReceipt_(r) {
  var p = PropertiesService.getScriptProperties(),
    key = 'submission:' + r.id;
  if (!p.getProperty(key)) p.setProperty(key, JSON.stringify({ id: r.id, status: 'pending' }));
}
function submissionStatus_(id) {
  var job = JSON.parse(
    PropertiesService.getScriptProperties().getProperty('submission:' + id) || 'null'
  );
  return job ? job.status : 'Not recorded (older signup)';
}
function deliverSubmissionReceipts_(c) {
  var p = PropertiesService.getScriptProperties(),
    all = p.getProperties(),
    attempted = 0;
  Object.keys(all)
    .filter(function (key) {
      return key.indexOf('submission:') === 0;
    })
    .sort()
    .forEach(function (key) {
      var job = JSON.parse(all[key]);
      if (job.status !== 'pending' || attempted >= 10) return;
      var r = bookingById_(job.id);
      if (!r) return; // Never email a request that was not saved.
      if (r.status !== 'pending' || at_(r.date, c.start).getTime() <= Date.now()) {
        job.status = 'skipped';
        p.setProperty(key, JSON.stringify(job));
        return; // Do not send an outdated awaiting-approval message after approval/cancellation.
      }
      try {
        if (MailApp.getRemainingDailyQuota() < 1) return;
        job.status = 'sending';
        p.setProperty(key, JSON.stringify(job));
        attempted++;
        MailApp.sendEmail({
          to: r.email,
          replyTo: organizerEmail_(),
          name: 'CS Wednesdays',
          subject: 'CS Wednesdays — Request submitted — ' + r.date,
          body:
            'Dear ' + r.name + ',\n\n' +
            'Your CS Wednesday request has been submitted and is awaiting organizer approval. This is not an approval or confirmation of your presentation.' +
            '\n\nRequested Wednesday: ' +
            r.date +
            '\nTime (A lunch): ' +
            c.start +
            '–' +
            c.end +
            ' Eastern\nRoom: ' +
            c.room +
            '\nName(s): ' +
            r.name +
            '\nPresentation topic: ' +
            r.topic +
            '\nActivity plan: ' +
            r.activity +
            '\nMeeting outline/plan: ' +
            r.details +
            '\n\nIf approved, you will receive a separate approval email and calendar invitation.' +
            '\nChanges or cancellation: email ' +
            organizerEmail_() +
            '.\n\nBest regards,\nShlok Joshi'
        });
        job.status = 'sent';
        job.sentAt = new Date().toISOString();
      } catch (e) {
        job.status = job.status === 'sending' ? 'unknown' : 'pending';
        console.error('Submission receipt needs review for booking ' + job.id);
      }
      p.setProperty(key, JSON.stringify(job));
    });
}

function queueConfirmation_(r) {
  if (r.status !== 'booked') return;
  var p = PropertiesService.getScriptProperties(),
    key = 'confirmation:' + r.id;
  var job = JSON.parse(p.getProperty(key) || 'null') || { id: r.id, status: 'pending' };
  prepareRecipients_(job, r);
  p.setProperty(key, JSON.stringify(job));
}
function recipientStatus_(job) {
  var states = Object.keys(job.recipients || {}).map(function (email) { return job.recipients[email]; });
  return states.some(function (s) { return s === 'unknown' || s === 'sending'; }) ? 'unknown'
    : states.some(function (s) { return s === 'pending'; }) ? 'pending'
    : states.length ? 'sent' : 'skipped';
}
function prepareRecipients_(job, r) {
  var previous = job.recipients;
  if (!previous) {
    previous = {};
    // A legacy delivery only contacted the stored submitter.
    if (job.status !== 'pending') previous[r.email] = job.status;
  }
  job.recipients = {};
  presenterEmails_(r).forEach(function (email) { job.recipients[email] = previous[email] || 'pending'; });
  job.status = recipientStatus_(job);
}
function confirmationStatus_(id) {
  var job = JSON.parse(
    PropertiesService.getScriptProperties().getProperty('confirmation:' + id) || 'null'
  );
  return job ? job.status : 'Not recorded (older signup)';
}
function deliverConfirmations_(c, attemptedInvites) {
  var p = PropertiesService.getScriptProperties(),
    all = p.getProperties(),
    attempted = 0;
  Object.keys(all)
    .filter(function (k) {
      return k.indexOf('confirmation:') === 0;
    })
    .sort()
    .forEach(function (key) {
      var job = JSON.parse(all[key]);
      if (!['pending', 'unknown'].includes(job.status) || attempted >= 10) return;
      var r = bookingById_(job.id);
      if (!r || r.status === 'pending') return; // A queued job cannot announce an uncommitted reservation.
      if (r.status !== 'booked' || at_(r.date, c.start).getTime() <= Date.now()) {
        job.status = 'skipped';
        p.setProperty(key, JSON.stringify(job));
        return;
      }
      prepareRecipients_(job, r);
      try {
        if (!Object.keys(job.recipients).some(function (email) { return job.recipients[email] === 'pending'; })) return;
        if (MailApp.getRemainingDailyQuota() < 1) return;
        if (attemptedInvites) attemptedInvites[r.id] = true;
        if (!inviteSafe_(r, c)) return; // Wait for a real invitation before emailing its link.
        var invitationJob = JSON.parse(p.getProperty('invite:' + r.id));
        var event = Calendar.Events.get(invitationJob.calendarId, invitationId_(r.id));
        if (!event.htmlLink || event.status === 'cancelled') return;
        presenters_(r).forEach(function (person) {
          if (job.recipients[person.email] !== 'pending' || attempted >= 10 || MailApp.getRemainingDailyQuota() < 1) return;
          job.recipients[person.email] = 'sending';
          p.setProperty(key, JSON.stringify(job));
          attempted++;
          try {
            MailApp.sendEmail({
              to: person.email,
              replyTo: organizerEmail_(),
              name: 'CS Wednesdays',
              subject: 'CS Wednesdays — Request approved — ' + r.date,
              body:
                'Dear ' + person.name + ',\n\n' +
                'Your CS Wednesday presentation request is approved.\n\nWednesday: ' +
                r.date +
                '\nTime (A lunch): ' +
                c.start +
                '–' +
                c.end +
                ' Eastern (America/New_York)\nRoom: ' +
                c.room +
                '\nName(s): ' +
                r.name +
                '\nPresentation topic: ' +
                r.topic +
                '\nActivity plan: ' +
                r.activity +
                '\nMeeting outline/plan: ' +
                r.details +
                '\n\nOpen your calendar invitation: ' +
                event.htmlLink +
                '\n\nNeed a change or cannot attend? Reply to this email or email ' +
                organizerEmail_() +
                ' ASAP.\n\nBest regards,\nShlok Joshi'
            });
            job.recipients[person.email] = 'sent';
          } catch (error) {
            job.recipients[person.email] = 'unknown';
            console.error('Reservation confirmation needs review for booking ' + job.id);
          }
          job.status = recipientStatus_(job);
          p.setProperty(key, JSON.stringify(job));
        });
        job.status = recipientStatus_(job);
        if (job.status === 'sent') job.sentAt = new Date().toISOString();
      } catch (e) {
        job.status = recipientStatus_(job);
        console.error('Reservation confirmation needs review for booking ' + job.id);
      }
      p.setProperty(key, JSON.stringify(job));
    });
}
function queueOrganizerNotice_(r, action, c) {
  var p = PropertiesService.getScriptProperties(),
    key = 'organizer-notice:' + r.id + ':' + r.revision;
  if (p.getProperty(key)) return;
  p.setProperty(
    key,
    JSON.stringify({
      id: r.id,
      revision: r.revision,
      action: action,
      status: 'pending',
      at: new Date().toISOString(),
      date: r.date,
      email: r.email,
      name: r.name,
      presenters: presenters_(r),
      topic: r.topic,
      activity: r.activity,
      details: r.details,
      bookingStatus: r.status
    })
  );
}
function deliverOrganizerNotices_(c) {
  var p = PropertiesService.getScriptProperties(),
    all = p.getProperties(),
    sent = 0;
  Object.keys(all)
    .filter(function (k) {
      return k.indexOf('organizer-notice:') === 0;
    })
    .sort()
    .forEach(function (key) {
      var job = JSON.parse(all[key]);
      if (job.status !== 'pending' || sent >= 10) return;
      var current = bookingById_(job.id);
      // Do not announce an uncommitted write. Jobs are saved before ledger mutation.
      if (!current || (current.revision || 1) < job.revision) return;
      try {
        if (MailApp.getRemainingDailyQuota() < 1) return;
        job.status = 'sending';
        p.setProperty(key, JSON.stringify(job));
        sent++;
        MailApp.sendEmail({
          to: organizerEmail_(),
          replyTo: job.email,
          name: 'CS Wednesdays',
          subject: 'CS Wednesdays — ' + job.action + ' — ' + job.date,
          body:
            job.action +
            '\nRecorded: ' +
            job.at +
            '\n\nWednesday: ' +
            job.date +
            '\nTime (A lunch): ' +
            c.start +
            '–' +
            c.end +
            ' Eastern\nRoom: ' +
            c.room +
            '\nName(s): ' +
            job.name +
            '\nPresenter emails: ' +
            (job.presenters || [{ email: job.email }]).map(function (person) { return person.email; }).join(', ') +
            '\nTopic: ' +
            job.topic +
            '\nActivity: ' +
            job.activity +
            '\nOutline: ' +
            job.details +
            '\nStatus at this update: ' +
            job.bookingStatus +
            '\nReference: ' +
            job.id +
            '\n\nManage all signups: ' +
            c.siteUrl +
            '?manage=1#organizer' +
            '\nVerify ' +
            organizerEmail_() +
            ' to open the organizer panel. This link grants no access on its own.' +
            '\n\nNew requests need your approval in the dashboard. Students receive a submission receipt now; their approval email and calendar invitation are sent only after approval.'
        });
        job.status = 'sent';
      } catch (e) {
        // Sending can succeed even if its response fails. Avoid duplicate mail on retries.
        job.status = job.status === 'sending' ? 'unknown' : 'pending';
        console.error('Organizer notification needs review for booking ' + job.id);
      }
      p.setProperty(key, JSON.stringify(job));
    });
}
function invitationId_(id) {
  return 'c5' + id.replace(/-/g, '').toLowerCase();
}
function privateCalendar_(calendarId) {
  var page;
  do {
    var result = Calendar.Acl.list(calendarId, page ? { pageToken: page } : {});
    if (
      (result.items || []).some(function (rule) {
        return rule.role !== 'none' && ['default', 'domain'].indexOf(rule.scope.type) >= 0;
      })
    )
      throw new Error('Invitation calendar must not be public or domain-shared.');
    page = result.nextPageToken;
  } while (page);
}
function missingEvent_(error) {
  return /\b404\b|\b410\b|not found|resource has been deleted/i.test(
    String(error.message || error)
  );
}
function inviteSafe_(r, c) {
  if (r.status === 'pending') return false;
  var props = PropertiesService.getScriptProperties(),
    key = 'invite:' + r.id;
  // Separate durable job survives a new reservation replacing a cancelled date's ledger record.
  var old = JSON.parse(props.getProperty(key) || 'null');
  if (r.status === 'cancelled' && !old) return true; // Declined before approval: no invitation to cancel.
  var emails = presenterEmails_(r);
  if (!old || old.status !== r.status || old.topic !== r.topic ||
      JSON.stringify(old.emails || [old.email]) !== JSON.stringify(emails)) {
    old = {
      id: r.id,
      date: r.date,
      email: r.email,
      emails: emails,
      topic: r.topic,
      status: r.status,
      calendarId: old ? old.calendarId : c.inviteCalendarId,
      pending: true
    };
    props.setProperty(key, JSON.stringify(old));
  }
  if (!old.pending) return true;
  try {
    deliverInvitation_(old, c);
    return true;
  } catch (e) {
    console.error('Invitation update pending for booking ' + r.id);
    return false;
  }
}
function deliverInvitation_(job, c) {
  var current = bookingById_(job.id);
  if (job.status !== 'cancelled' && (!current || current.status !== 'booked')) return;
  privateCalendar_(job.calendarId);
  if (job.status === 'booked' && at_(job.date, c.start).getTime() <= Date.now()) {
    job.pending = false;
    PropertiesService.getScriptProperties().setProperty('invite:' + job.id, JSON.stringify(job));
    return; // Never send a stale invitation after the presentation has started.
  }
  var id = invitationId_(job.id),
    existing;
  try {
    existing = Calendar.Events.get(job.calendarId, id);
  } catch (e) {
    if (!missingEvent_(e)) throw e;
  }
  if (job.status === 'cancelled') {
    if (existing && existing.status !== 'cancelled')
      Calendar.Events.remove(job.calendarId, id, { sendUpdates: 'all' });
  } else if (existing && existing.status === 'cancelled') {
    // Google can retain a deleted event under the stable ID. Patching its
    // summary/guests does not restore it, so keep the repair visibly pending.
    throw new Error('Invitation was deleted. Cancel and arrange a new reservation.');
  } else if (!existing) {
    Calendar.Events.insert(
      {
        id: id,
        summary: 'CS Wednesday: ' + job.topic,
        description:
          'Your Wednesday A lunch presentation is reserved (first half of lunch).\nRoom: ' +
          c.room +
          '\nChanges or cancellation: email ' +
          organizerEmail_() +
          '\nStudents cannot edit or cancel online. Your date remains reserved until the organizer cancels it. Declining this invitation does not cancel the reservation.',
        location: c.room,
        visibility: 'private',
        start: { dateTime: at_(job.date, c.start).toISOString(), timeZone: CSW_SCHEDULE.timezone },
        end: { dateTime: at_(job.date, c.end).toISOString(), timeZone: CSW_SCHEDULE.timezone },
        attendees: (job.emails || [job.email]).map(function (email) { return { email: email, responseStatus: 'needsAction' }; }),
        guestsCanModify: false,
        guestsCanInviteOthers: false,
        guestsCanSeeOtherGuests: false,
        reminders: { useDefault: false }
      },
      job.calendarId,
      { sendUpdates: 'all' }
    );
  } else if (existing.summary !== 'CS Wednesday: ' + job.topic ||
      JSON.stringify((existing.attendees || []).map(function (person) { return person.email; }).sort()) !==
      JSON.stringify((job.emails || [job.email]).slice().sort())) {
    var attendees = (job.emails || [job.email]).map(function (email) {
      return (existing.attendees || []).filter(function (person) { return person.email === email; })[0] ||
        { email: email, responseStatus: 'needsAction' };
    });
    Calendar.Events.patch({ summary: 'CS Wednesday: ' + job.topic, attendees: attendees }, job.calendarId, id, {
      sendUpdates: 'all'
    });
  }
  // A stable event ID makes a retry after a lost API response safe without a second invitation.
  job.pending = false;
  PropertiesService.getScriptProperties().setProperty('invite:' + job.id, JSON.stringify(job));
}
function reminderDue_(r, hours, now, c) {
  var start = at_(r.date, c.start).getTime(),
    due = start - hours * 3600000;
  return (
    r.status === 'booked' &&
    !closure_(r.date, c) &&
    now >= due &&
    now < start &&
    Date.parse(r.approvedAt || r.createdAt) <= due &&
    (hours !== 24 || now < start - 3600000)
  );
}
function sendReminder_(r, hours, c) {
  if (r.status !== 'booked') return;
  var props = PropertiesService.getScriptProperties(),
    key = 'reminder:' + r.id + ':' + hours;
  var job = JSON.parse(props.getProperty(key) || 'null') || { status: 'pending' };
  prepareRecipients_(job, r);
  presenters_(r).forEach(function (person) {
    if (job.recipients[person.email] !== 'pending' || MailApp.getRemainingDailyQuota() < 1) return;
    // Persist each recipient before sending, so an ambiguous send does not repeat other emails.
    job.recipients[person.email] = 'sending';
    props.setProperty(key, JSON.stringify(job));
    try {
      MailApp.sendEmail({
        to: person.email,
        replyTo: c.contact,
        name: 'CS Wednesdays',
        subject: 'Reminder: CS Wednesday ' + (hours === 24 ? 'tomorrow' : 'in about an hour'),
        body:
          'Dear ' + person.name + ',\n\n' +
          'You are hosting CS Wednesday on ' +
          r.date +
          ' from ' +
          c.start +
          ' to ' +
          c.end +
          ' (America/New_York).\nRoom: ' +
          c.room +
          '\nTopic: ' +
          r.topic +
          '\n\nPlease have your presentation and equipment ready.\nChanges or cancellation: email ' +
          organizerEmail_() +
          '.\n\nBest regards,\nShlok Joshi'
      });
      job.recipients[person.email] = 'sent';
    } catch (e) {
      job.recipients[person.email] = 'unknown';
      console.error('Reminder delivery needs review for booking ' + r.id);
    }
    job.status = recipientStatus_(job);
    job.at = new Date().toISOString();
    props.setProperty(key, JSON.stringify(job));
  });
}
// Install one time-driven trigger, every 15 minutes, after testing with the calendar owner.
function notificationsTick_() {
  locked_(function () {
    var c = config_(),
      props = PropertiesService.getScriptProperties(),
      attempted = {};
    deliverOrganizerNotices_(c);
    deliverSubmissionReceipts_(c);
    deliverConfirmations_(c, attempted);
    dates_()
      .map(record_)
      .filter(Boolean)
      .forEach(function (r) {
        if (
          !attempted[r.id] &&
          (r.status === 'cancelled' || at_(r.date, c.end).getTime() > Date.now())
        ) {
          attempted[r.id] = true;
          inviteSafe_(r, c);
        }
      });
    // Retry old cancellation jobs even after the slot has been booked by someone else.
    var all = props.getProperties();
    Object.keys(all)
      .filter(function (k) {
        return k.indexOf('invite:') === 0;
      })
      .forEach(function (k) {
        var job = JSON.parse(all[k]);
        var current = record_(job.date);
        if (
          job.status === 'booked' &&
          (!current || current.id !== job.id || current.status === 'cancelled')
        ) {
          job.status = 'cancelled';
          job.pending = true;
          props.setProperty(k, JSON.stringify(job));
        }
        if (job.pending && !attempted[job.id])
          try {
            deliverInvitation_(job, c);
          } catch (e) {
            console.error('Invitation job still pending: ' + job.id);
          }
      });
    dates_()
      .map(record_)
      .filter(Boolean)
      .forEach(function (r) {
        var now = Date.now();
        var due = [24, 1].filter(function (hours) {
          return reminderDue_(r, hours, now, c);
        });
        if (!due.length) return;
        // Do not remind someone to attend a session that is now blocked by another event.
        if (
          events_(r.date, c, calendar_(c)).some(function (e) {
            return !owned_(e, r.date);
          })
        )
          return;
        due.forEach(function (hours) {
          sendReminder_(r, hours, c);
        });
      });
  });
}
