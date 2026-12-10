// Generates a read-only draft. Posting requires the owner's approval of that exact week's message.
function getSchoologyReminder() {
  return schoologyReminderAt_(new Date());
}
function schoologyReminderAt_(now) {
  var c = config_(), today = dateKey_(now);
  var day = new Date(today + 'T12:00:00Z'), weekday = day.getUTCDay();
  // Monday through Sunday belong to the same school week.
  day.setUTCDate(day.getUTCDate() + 3 - (weekday === 0 ? 7 : weekday));
  var date = day.toISOString().slice(0, 10);
  var result = { date: date, timezone: 'America/New_York', eligible: false, scheduled: false, text: '' };
  if (dates_().indexOf(date) < 0 || closure_(date, c)) { result.reason = 'No CS Wednesday this school week.'; return result; }
  var booking = record_(date);
  if (!booking || booking.status !== 'booked') { result.reason = 'No approved presentation this week.'; return result; }
  if (events_(date, c, calendar_(c)).some(function (event) { return !owned_(event, date); })) {
    result.reason = 'A calendar conflict blocks this presentation. Check with the organizer.'; return result;
  }
  result.scheduled = true;
  result.topic = booking.topic; result.room = c.room;
  result.text = 'Good morning CSHS Members!\n\nWe will have CS Wednesday at ' + c.room +
    ' during A-lunch this Wednesday. This is a great opportunity to get CSHS points and learn something new! ' +
    'Stop by to see the presentation on "' + booking.topic + '!"';
  result.eligible = weekday === 1 && now.getTime() >= at_(today, '08:30').getTime() && now.getTime() < at_(today, '12:00').getTime();
  result.reason = result.eligible ? 'Ready to request Shlok’s approval. Check Schoology for an existing post and show him this exact draft before posting.' :
    'Preview only. Monday reminder preparation starts at 8:30 AM Eastern; posting always requires Shlok’s approval.';
  return result;
}
