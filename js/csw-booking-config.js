// Public configuration only. Never put credentials or private signup data here.
window.CSW_BOOKING = {
  tutoringEnabled: true, // Uses the school-owned tutoring deployment.
  // Enable these only after deploying Feedback.gs, FeedbackPage.html and Archive.html.
  feedbackEnabled: false,
  archiveEnabled: false,
  // School-owned signup and calendar. Sign in with an HCPS account.
  webAppUrl:
    'https://script.google.com/a/macros/henricostudents.org/s/AKfycbwYgVT2pCErlo0RmtQFG-ZAAOkMT2StPRUWQQPBRdzZ71bXyG7IqYL7NGSJl91qoogOgw/exec',
  // Availability calendar only; private invitation calendar is never exposed here.
  calendarId:
    'c_4a0e246914471332a88846147a90c3466a7ea8be6ac8716b0de3cb3e7af71381@group.calendar.google.com'
};
