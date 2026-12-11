// Presenter reflections stay private. Slides enter a private review queue before publication.
var CSW_UPLOAD_LIMIT = 10 * 1024 * 1024;
var CSW_FEEDBACK_LIMIT = 200;

function feedbackProperties_() {
  return PropertiesService.getScriptProperties();
}
function feedbackRead_(key) {
  return JSON.parse(feedbackProperties_().getProperty(key) || 'null');
}
function feedbackStore_(key, value) {
  var json = JSON.stringify(value), all = feedbackProperties_().getProperties();
  function bytes(text) { return Utilities.newBlob(text).getBytes().length; }
  var used = Object.keys(all).reduce(function (sum, k) {
    return sum + bytes(k) + bytes(all[k]);
  }, 0);
  if (bytes(json) > 8000 || used - bytes(all[key] || '') + bytes(json) + bytes(key) > 400000)
    throw new Error('Storage is nearly full. Contact the organizer to archive older records.');
  feedbackProperties_().setProperty(key, json);
}
function feedbackRecords_(prefix) {
  var all = feedbackProperties_().getProperties();
  return Object.keys(all).filter(function (key) {
    return key.indexOf(prefix) === 0;
  }).map(function (key) { return JSON.parse(all[key]); });
}
function feedbackKey_(bookingId, email) {
  return 'feedback:' + digest_(bookingId + ':' + email);
}
function feedbackOwner_(token) {
  if (identity_(token) !== organizerEmail_())
    throw new Error('You do not have permission to manage presenter emails and presentations.');
}
function feedbackBooking_(id, email, ownerUpload) {
  var r = bookingById_(id), c = config_();
  if (!r || r.status !== 'booked' || (!isPresenter_(r, email) && !(ownerUpload && email === organizerEmail_())))
    throw new Error('This presentation is not available for your account.');
  if (at_(r.date, c.end).getTime() > Date.now())
    throw new Error('The feedback form opens after your presentation ends.');
  if (closure_(r.date, c)) throw new Error('This session is closed. Contact the organizer.');
  return r;
}
function feedbackDashboard(token) {
  var email = identity_(token), c = config_();
  var decks = feedbackRecords_('presentation:');
  return {
    email: email,
    role: email === organizerEmail_() ? 'owner' : 'presenter',
    feedbackEnabled: feedbackProperties_().getProperty('FEEDBACK_ENABLED') === 'true',
    bookings: dates_().map(record_).filter(function (r) {
      return r && r.status === 'booked' && (isPresenter_(r, email) || email === organizerEmail_()) &&
        at_(r.date, c.end).getTime() <= Date.now() && !closure_(r.date, c);
    }).map(function (r) {
      var slides = decks.filter(function (deck) { return deck.bookingId === r.id; });
      return {
        id: r.id, date: r.date, topic: r.topic,
        canSubmit: isPresenter_(r, email),
        names: presenters_(r).map(function (p) { return p.name; }),
        feedback: feedbackRead_(feedbackKey_(r.id, email)),
        hasSlides: slides.length > 0,
        slides: slides.map(function (deck) {
          return { id: deck.id, fileName: deck.fileName, status: deck.status,
            reviewNotes: deck.review && deck.review.decision === 'needs_changes' ? deck.review.notes : '' };
        })
      };
    }).sort(function (a, b) { return b.date.localeCompare(a.date); })
  };
}
function feedbackHash_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
}
function feedbackBytesText_(bytes, start, length) {
  return bytes.slice(start, start + length).map(function (b) {
    return String.fromCharCode((b + 256) % 256);
  }).join('');
}
function feedbackZip_(bytes) {
  // Inspect the ZIP directory without decompressing untrusted uploads.
  function n(at, count) {
    if (at < 0 || at + count > bytes.length) throw new Error('Invalid PowerPoint file.');
    var value = 0;
    for (var i = count - 1; i >= 0; i--) value = value * 256 + ((bytes[at + i] + 256) % 256);
    return value;
  }
  var end = -1;
  for (var k = bytes.length - 22; k >= Math.max(0, bytes.length - 65557); k--) {
    if (n(k, 4) === 0x06054b50 && k + 22 + n(k + 20, 2) === bytes.length) { end = k; break; }
  }
  if (end < 0 || n(end + 4, 2) || n(end + 6, 2)) throw new Error('Invalid PowerPoint file.');
  var count = n(end + 10, 2), at = n(end + 16, 4), size = n(end + 12, 4);
  if (!count || count > 2000 || n(end + 8, 2) !== count || at + size !== end)
    throw new Error('Invalid or oversized PowerPoint package.');
  var names = {}, expanded = 0;
  for (var i = 0; i < count; i++) {
    if (n(at, 4) !== 0x02014b50 || (n(at + 8, 2) & 1))
      throw new Error('Encrypted or invalid PowerPoint files are not supported.');
    var nameLength = n(at + 28, 2), extra = n(at + 30, 2), comment = n(at + 32, 2);
    var name = feedbackBytesText_(bytes, at + 46, nameLength);
    expanded += n(at + 24, 4);
    if (expanded > 50 * 1024 * 1024 || /(^|\/)\.\.(\/|$)|\\|^\/|vbaProject/i.test(name))
      throw new Error('This PowerPoint package is not supported. Export a PDF instead.');
    if (names[name]) throw new Error('Invalid PowerPoint package.');
    names[name] = true;
    at += 46 + nameLength + extra + comment;
    if (at > end) throw new Error('Invalid PowerPoint package.');
  }
  if (at !== end || !names['[Content_Types].xml'] || !names['ppt/presentation.xml'] || !names['_rels/.rels'])
    throw new Error('Upload a PowerPoint presentation, not another ZIP file.');
}
function feedbackFile_(file) {
  if (!file || typeof file.base64 !== 'string') throw new Error('Choose a PDF or PowerPoint file.');
  var name = String(file.name || '').trim();
  if (!name || name.length > 150 || /[\x00-\x1f\x7f<>:"/\\|?*]/.test(name) || /[. ]$/.test(name))
    throw new Error('Use a simple file name ending in .pdf, .ppt, or .pptx.');
  var ext = name.split('.').pop().toLowerCase();
  var types = {
    pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  if (!types[ext] || (file.mimeType && file.mimeType !== types[ext] && file.mimeType !== 'application/octet-stream'))
    throw new Error('Only PDF, PPT, and PPTX files are accepted.');
  if (!file.base64.length || file.base64.length > Math.ceil(CSW_UPLOAD_LIMIT / 3) * 4 ||
    file.base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.base64))
    throw new Error('Choose a valid file no larger than 10 MB.');
  var bytes;
  try { bytes = Utilities.base64Decode(file.base64); }
  catch (e) { throw new Error('The file could not be read. Choose it again.'); }
  if (!bytes.length || bytes.length > CSW_UPLOAD_LIMIT) throw new Error('Files must be no larger than 10 MB.');
  if (ext === 'pdf' && (feedbackBytesText_(bytes, 0, 5) !== '%PDF-' ||
    feedbackBytesText_(bytes, Math.max(0, bytes.length - 1024), 1024).indexOf('%%EOF') < 0))
    throw new Error('This file is not a valid PDF. Export it again.');
  if (ext === 'ppt') {
    var signature = [208, 207, 17, 224, 161, 177, 26, 225];
    var text = feedbackBytesText_(bytes, 0, bytes.length);
    if (!signature.every(function (b, i) { return (bytes[i] + 256) % 256 === b; }) ||
      text.indexOf('P\x00o\x00w\x00e\x00r\x00P\x00o\x00i\x00n\x00t\x00 \x00D\x00o\x00c\x00u\x00m\x00e\x00n\x00t\x00') < 0)
      throw new Error('This file is not a PowerPoint presentation. Export a PDF or PPTX instead.');
  }
  if (ext === 'pptx') {
    if (feedbackBytesText_(bytes, 0, 4) !== 'PK\x03\x04') throw new Error('Invalid PowerPoint file.');
    feedbackZip_(bytes);
  }
  return { name: name, mimeType: types[ext], bytes: bytes, size: bytes.length, sha256: feedbackHash_(bytes) };
}
function feedbackRequest_(email, requestId) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestId))
    throw new Error('Refresh the form and try again.');
  return digest_(email + ':' + requestId);
}
function feedbackFolder_() {
  var id = feedbackProperties_().getProperty('PRESENTATION_FOLDER_ID');
  if (!id) throw new Error('Slide uploads are not connected yet. Contact the organizer.');
  var folder = DriveApp.getFolderById(id);
  if (folder.isTrashed() || folder.getSharingAccess() !== DriveApp.Access.PRIVATE || folder.getEditors().length ||
      folder.getViewers().length || !folder.getOwner() || folder.getOwner().getEmail() !== organizerEmail_())
    throw new Error('The upload folder must be private. Contact the organizer.');
  return folder;
}
function feedbackDeck_(booking, email, key, upload) {
  var id = digest_(booking.id + ':' + key), old = feedbackRead_('presentation:' + id);
  if (old) {
    if (old.sha256 !== upload.sha256 || old.fileName !== upload.name || old.mimeType !== upload.mimeType || old.size !== upload.size)
      throw new Error('That submission was already used for another file.');
    return old;
  }
  var presentations = feedbackRecords_('presentation:');
  if (presentations.length >= CSW_FEEDBACK_LIMIT)
    throw new Error('The presentation archive needs maintenance. Contact the organizer.');
  if (presentations.filter(function (entry) {
    return entry.bookingId === booking.id && entry.uploadedBy === email;
  }).length >= 5) throw new Error('You have submitted five versions. Contact the organizer before uploading another.');
  var folder = feedbackFolder_(), stableName = 'CSW-' + id + '--' + upload.name;
  // A stable name recovers a file created before an interrupted response, without another copy.
  var matches = folder.getFilesByName(stableName), file;
  if (matches.hasNext()) {
    file = matches.next();
    if (matches.hasNext() || feedbackHash_(file.getBlob().getBytes()) !== upload.sha256)
      throw new Error('This upload needs organizer review before retrying.');
  } else {
    file = folder.createFile(Utilities.newBlob(upload.bytes, upload.mimeType, stableName));
  }
  if (file.getEditors().length || file.getViewers().length || !file.getOwner() || file.getOwner().getEmail() !== organizerEmail_())
    throw new Error('The uploaded file has unexpected sharing. Email ' + organizerEmail_() + '.');
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
  var entry = {
    id: id, bookingId: booking.id, date: booking.date, topic: booking.topic,
    presenters: presenters_(booking).map(function (p) { return p.name; }),
    fileId: file.getId(), fileName: upload.name, mimeType: upload.mimeType, size: upload.size,
    sha256: upload.sha256, revision: upload.sha256, status: 'pending_review', review: null,
    uploadedBy: email, uploadedAt: new Date().toISOString()
  };
  feedbackStore_('presentation:' + id, entry);
  return entry;
}
function submitPresentationFeedback(input) {
  input = input || {};
  return locked_(function () {
    var email = identity_(input.token), booking = feedbackBooking_(input.bookingId, email, false);
    var key = feedbackRequest_(email, input.requestId), upload = input.file ? feedbackFile_(input.file) : null;
    var rating = Number(input.rating), hours = Number(input.preparationHours);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
      throw new Error('Rate your presentation from 1 to 5.');
    if (input.preparationHours === '' || input.preparationHours === null || typeof input.preparationHours === 'undefined' ||
      !Number.isFinite(hours) || hours < 0 || hours > 200)
      throw new Error('Enter preparation time between 0 and 200 hours.');
    if (['yes', 'no', 'not_applicable'].indexOf(input.cow) < 0)
      throw new Error('Choose whether this was your Consultant of the Week presentation.');
    var answer = {
      bookingId: booking.id, email: email, rating: rating,
      wentWell: clean_(input.wentWell, 'what went well', 1200, true),
      improveNextTime: clean_(input.improveNextTime, 'what you would change', 1200, true),
      preparationHours: hours, learned: clean_(input.learned, 'what you learned', 1200, true), cow: input.cow
    };
    if (Utilities.newBlob(JSON.stringify(answer)).getBytes().length > 6500)
      throw new Error('Please shorten your reflection answers before submitting.');
    var fingerprint = digest_(JSON.stringify(answer) + (upload ? upload.sha256 + upload.name : ''));
    var prior = feedbackRead_('feedback-request:' + key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('That submission has already been saved. Reload before editing it.');
      return prior.result;
    }
    var responseKey = feedbackKey_(booking.id, email), old = feedbackRead_(responseKey);
    if (old && old.requestKey !== key) throw new Error('You already submitted feedback for this presentation. Contact the organizer for changes.');
    if (old) {
      // The reflection can be saved even when the final retry receipt fails.
      // Recover that receipt without replacing already-saved answers. Older
      // records did not store a fingerprint, so reconstruct it from their data.
      var savedAnswer = {};
      Object.keys(answer).forEach(function (field) { savedAnswer[field] = old[field]; });
      var savedDeck = old.presentationId ? feedbackRead_('presentation:' + old.presentationId) : null;
      var savedFingerprint = old.requestFingerprint || digest_(JSON.stringify(savedAnswer) +
        (savedDeck ? savedDeck.sha256 + savedDeck.fileName : ''));
      if (savedFingerprint !== fingerprint)
        throw new Error('That submission has already been saved. Reload before editing it.');
      var recovered = { saved: true, bookingId: booking.id, presentationId: old.presentationId || null };
      feedbackStore_('feedback-request:' + key, { fingerprint: fingerprint, result: recovered });
      return recovered;
    }
    if (feedbackRecords_('feedback:').length >= CSW_FEEDBACK_LIMIT)
      throw new Error('Feedback storage needs maintenance. Contact the organizer.');
    if (!upload && !feedbackRecords_('presentation:').some(function (deck) { return deck.bookingId === booking.id; }))
      throw new Error('Please upload your slides. If another presenter already uploaded them, refresh this page.');
    var deck = upload ? feedbackDeck_(booking, email, key, upload) : null;
    answer.submittedAt = new Date().toISOString();
    answer.requestKey = key;
    answer.requestFingerprint = fingerprint;
    answer.presentationId = deck ? deck.id : null;
    feedbackStore_(responseKey, answer);
    var result = { saved: true, bookingId: booking.id, presentationId: answer.presentationId };
    feedbackStore_('feedback-request:' + key, { fingerprint: fingerprint, result: result });
    return result;
  });
}
function ownerUploadPresentation(input) {
  input = input || {};
  return locked_(function () {
    feedbackOwner_(input.token);
    var email = identity_(input.token), booking = feedbackBooking_(input.bookingId, email, true);
    var key = feedbackRequest_(email, input.requestId), upload = feedbackFile_(input.file);
    return feedbackDeckView_(feedbackDeck_(booking, email, key, upload), true);
  });
}
function submitPresenterSlides(input) {
  input = input || {};
  return locked_(function () {
    var email = identity_(input.token), booking = feedbackBooking_(input.bookingId, email, false);
    var key = feedbackRequest_(email, input.requestId), upload = feedbackFile_(input.file);
    var entry = feedbackDeck_(booking, email, key, upload);
    return { saved: true, bookingId: booking.id, presentationId: entry.id };
  });
}
function feedbackEmbedUrl_(file) {
  var id = String(file.getId()), key = file.getResourceKey ? file.getResourceKey() : null;
  if (!/^[A-Za-z0-9_-]+$/.test(id) || (key && !/^[A-Za-z0-9_-]+$/.test(String(key))))
    throw new Error('The presentation does not have a valid Drive preview address.');
  return 'https://drive.google.com/file/d/' + id + '/preview' + (key ? '?resourcekey=' + key : '');
}
function feedbackDeckView_(entry, owner) {
  var file = DriveApp.getFileById(entry.fileId);
  if (file.isTrashed()) throw new Error('The presentation file is in Drive Trash. Restore it before reviewing.');
  var result = {
    id: entry.id, bookingId: entry.bookingId, date: entry.date, topic: entry.topic,
    presenters: entry.presenters.slice(), fileName: entry.fileName, mimeType: entry.mimeType,
    size: entry.size, previewUrl: file.getUrl(), embedUrl: feedbackEmbedUrl_(file), downloadUrl: file.getDownloadUrl(),
    publishedAt: entry.publishedAt || null
  };
  if (owner) {
    result.sha256 = entry.sha256; result.revision = entry.revision; result.status = entry.status;
    result.review = entry.review; result.uploadedAt = entry.uploadedAt; result.uploadedBy = entry.uploadedBy;
  }
  return result;
}
function presentationReviewQueue(token) {
  feedbackOwner_(token);
  return feedbackRecords_('presentation:').sort(function (a, b) {
    return b.uploadedAt.localeCompare(a.uploadedAt);
  }).map(function (entry) {
    var row;
    try { row = feedbackDeckView_(entry, true); }
    catch (e) {
      return {
        id: entry.id, bookingId: entry.bookingId, date: entry.date, topic: entry.topic,
        presenters: entry.presenters.slice(), fileName: entry.fileName, mimeType: entry.mimeType,
        size: entry.size, sha256: entry.sha256, revision: entry.revision,
        status: 'unavailable', storedStatus: entry.status, review: entry.review,
        uploadedAt: entry.uploadedAt, uploadedBy: entry.uploadedBy, publishedAt: entry.publishedAt || null,
        previewUrl: null, embedUrl: null, downloadUrl: null, unavailable: true,
        integrityIssue: 'The file is missing or inaccessible. Restore it in Drive, or unpublish its archive entry.'
      };
    }
    try { feedbackReviewEntry_(entry.id, entry.revision); }
    catch (e) { row.integrityIssue = e.message; }
    return row;
  });
}
function presenterFeedbackForOwner(token, bookingId) {
  feedbackOwner_(token);
  return feedbackRecords_('feedback:').filter(function (answer) { return answer.bookingId === bookingId; });
}
function bookingFeedbackStatus_(booking, config, properties) {
  if (booking.status !== 'booked' || at_(booking.date, config.end).getTime() > Date.now() ||
      closure_(booking.date, config) || JSON.parse(properties['booking:' + booking.date] || 'null')?.id !== booking.id)
    return null;
  var result = { ready: 0, sent: 0, submitted: 0, uncertain: 0 };
  presenterEmails_(booking).forEach(function (email) {
    var mail = JSON.parse(properties['feedback-mail:' + digest_(booking.id + ':' + email)] || 'null');
    result[properties[feedbackKey_(booking.id, email)] ? 'submitted' :
      !mail ? 'ready' : mail.status === 'sent' ? 'sent' : 'uncertain']++;
  });
  return result;
}
function feedbackDeliveryStatus(token) {
  feedbackOwner_(token);
  var rows = [], c = config_();
  dates_().map(record_).filter(function (r) {
    return r && r.status === 'booked' && at_(r.date, c.end).getTime() <= Date.now() && !closure_(r.date, c) &&
      !events_(r.date, c, calendar_(c)).some(function (event) { return !owned_(event, r.date); });
  }).forEach(function (r) {
    presenters_(r).forEach(function (presenter) {
      var mail = feedbackRead_('feedback-mail:' + digest_(r.id + ':' + presenter.email));
      rows.push({ bookingId: r.id, email: presenter.email, name: presenter.name, topic: r.topic, date: r.date,
        at: mail ? mail.at : at_(r.date, c.end).toISOString(),
        status: feedbackRead_(feedbackKey_(r.id, presenter.email)) ? 'submitted' :
          mail ? (['sent', 'sending', 'unknown'].indexOf(mail.status) >= 0 ? mail.status : 'unknown') : 'ready' });
    });
  });
  return rows.sort(function (a, b) { return b.date.localeCompare(a.date) || a.email.localeCompare(b.email); });
}
function ownerPresentationBookings(token) {
  feedbackOwner_(token);
  var c = config_();
  return dates_().map(record_).filter(function (r) {
    return r && r.status === 'booked' && at_(r.date, c.end).getTime() <= Date.now() && !closure_(r.date, c);
  }).map(function (r) {
    return { id: r.id, date: r.date, topic: r.topic, names: presenters_(r).map(function (p) { return p.name; }) };
  }).sort(function (a, b) { return b.date.localeCompare(a.date); });
}
function feedbackReviewEntry_(id, revision) {
  var entry = feedbackRead_('presentation:' + id);
  if (!entry || entry.revision !== revision) throw new Error('The upload changed. Refresh and review it again.');
  var file = DriveApp.getFileById(entry.fileId);
  if (file.isTrashed()) throw new Error('The presentation file is in Drive Trash. Restore it before reviewing.');
  if (file.getEditors().length || file.getViewers().length || !file.getOwner() || file.getOwner().getEmail() !== organizerEmail_())
    throw new Error('The file has unexpected sharing. Check its settings before publishing.');
  if (feedbackHash_(file.getBlob().getBytes()) !== entry.sha256)
    throw new Error('The file changed after upload. Upload the new version and review it again.');
  var booking = bookingById_(entry.bookingId);
  if (!booking || booking.status !== 'booked' || booking.date !== entry.date || booking.topic !== entry.topic ||
    JSON.stringify(presenters_(booking).map(function (p) { return p.name; })) !== JSON.stringify(entry.presenters))
    throw new Error('The session details changed. Upload and review the presentation again.');
  var c = config_();
  if (closure_(booking.date, c) || at_(booking.date, c.end).getTime() > Date.now())
    throw new Error('This presentation is closed or has not ended. It cannot be published.');
  return entry;
}
function reviewPresentation(input) {
  input = input || {};
  return locked_(function () {
    feedbackOwner_(input.token);
    var entry = feedbackReviewEntry_(input.id, input.revision);
    if (entry.status === 'published') throw new Error('Unpublish this presentation before changing its review.');
    if (['approved', 'needs_changes'].indexOf(input.decision) < 0) throw new Error('Choose a review decision.');
    entry.review = {
      decision: input.decision, notes: clean_(input.notes, 'review notes', 1200, true),
      reviewedBy: organizerEmail_(), reviewedAt: new Date().toISOString(), revision: entry.revision
    };
    entry.status = input.decision === 'approved' ? 'ready_to_publish' : 'needs_changes';
    feedbackStore_('presentation:' + entry.id, entry);
    return feedbackDeckView_(entry, true);
  });
}
function publishPresentation(token, id, revision) {
  return locked_(function () {
    feedbackOwner_(token);
    var entry = feedbackReviewEntry_(id, revision);
    if (!entry.review || entry.review.decision !== 'approved' || entry.review.revision !== entry.revision ||
      entry.review.reviewedBy !== organizerEmail_())
      throw new Error('Review the actual slides and approve this version before publishing.');
    if (feedbackRecords_('presentation:').some(function (other) {
      return other.id !== id && other.bookingId === entry.bookingId && other.status === 'published';
    })) throw new Error('This session already has a published deck. Unpublish it before replacing it.');
    var file = DriveApp.getFileById(entry.fileId);
    file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
    if (file.getSharingAccess() !== DriveApp.Access.DOMAIN_WITH_LINK)
      throw new Error('School sharing could not be enabled. The presentation was not published.');
    entry.status = 'published';
    entry.publishedAt = entry.publishedAt || new Date().toISOString();
    entry.publishedBy = organizerEmail_();
    feedbackStore_('presentation:' + id, entry);
    return feedbackDeckView_(entry, true);
  });
}
function unpublishPresentation(token, id) {
  return locked_(function () {
    feedbackOwner_(token);
    var entry = feedbackRead_('presentation:' + id);
    if (!entry) throw new Error('Presentation not found.');
    // Hide the archive row before revoking the link; retry is safe if Drive is temporarily unavailable.
    entry.status = 'unpublishing';
    feedbackStore_('presentation:' + id, entry);
    var file = DriveApp.getFileById(entry.fileId);
    file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
    if (file.getSharingAccess() !== DriveApp.Access.PRIVATE || file.getEditors().length || file.getViewers().length)
      throw new Error('Private access could not be confirmed. The archive entry is hidden; check Drive sharing and retry.');
    entry.status = 'ready_to_publish';
    entry.publishedAt = null;
    feedbackStore_('presentation:' + id, entry);
    return presentationReviewQueue(token).filter(function (row) { return row.id === id; })[0];
  });
}
function publishedPresentations() {
  return feedbackRecords_('presentation:').filter(function (entry) {
    return entry.status === 'published';
  }).sort(function (a, b) { return b.date.localeCompare(a.date); }).map(function (entry) {
    try {
      feedbackReviewEntry_(entry.id, entry.revision);
      if (!entry.review || entry.review.decision !== 'approved' || entry.review.revision !== entry.revision ||
        entry.review.reviewedBy !== organizerEmail_() || closure_(entry.date, config_()) ||
        DriveApp.getFileById(entry.fileId).getSharingAccess() !== DriveApp.Access.DOMAIN_WITH_LINK) return null;
      return feedbackDeckView_(entry, false);
    } catch (e) { return null; }
  }).filter(Boolean);
}
function setupPresentationFeedback() {
  requireSchoolOwner_();
  return locked_(function () {
    var props = feedbackProperties_();
    if (!props.getProperty('PRESENTATION_FOLDER_ID')) {
      var folder = DriveApp.createFolder('CS Wednesday presentation uploads');
      folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
      props.setProperty('PRESENTATION_FOLDER_ID', folder.getId());
    }
    feedbackFolder_();
    return 'Private slide storage is configured. Manual presenter emails are ' +
      (props.getProperty('FEEDBACK_ENABLED') === 'true' ? 'enabled.' : 'not enabled.') +
      ' Forms are sent only after clicking Send post-Wednesday form on the website.';
  });
}
function enablePresentationFeedback() {
  requireSchoolOwner_();
  return locked_(function () {
    feedbackFolder_();
    var props = feedbackProperties_(), today = dateKey_(new Date()), start = props.getProperty('FEEDBACK_START_DATE');
    // Re-running deployment setup must not erase older delivery-status history.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || start > today) start = today;
    props.setProperties({ FEEDBACK_ENABLED: 'true', FEEDBACK_START_DATE: start });
    return 'Manual presenter emails are enabled. Choose a completed session on the website and click Send post-Wednesday form.';
  });
}
function sendPresentationFeedback_(token, bookingId) {
  return locked_(function () {
    feedbackOwner_(token);
    var props = feedbackProperties_(), c = config_();
    if (props.getProperty('FEEDBACK_ENABLED') !== 'true')
      throw new Error('Presenter emails are not enabled yet. Finish the website setup first.');
    var deployment = ScriptApp.getService().getUrl() || '';
    var deployed = /^https:\/\/script\.google\.com\/(?:a\/macros\/henricostudents\.org\/s|macros\/s)\/[\w-]+\/exec$/.test(deployment);
    if (!deployed && !/^http:\/\/127\.0\.0\.1:\d+\/mock-app$/.test(deployment))
      // Apps Script can omit or return a development URL from an HTML service callback.
      deployment = 'https://script.google.com/a/macros/henricostudents.org/s/AKfycbwYgVT2pCErlo0RmtQFG-ZAAOkMT2StPRUWQQPBRdzZ71bXyG7IqYL7NGSJl91qoogOgw/exec';
    var quota = MailApp.getRemainingDailyQuota();
    if (bookingId === null) return { ready: true };
    var r = feedbackBooking_(bookingId, organizerEmail_(), true);
    if (events_(r.date, c, calendar_(c)).some(function (event) { return !owned_(event, r.date); }))
      throw new Error('This session conflicts with another calendar event. Check the schedule before sending.');
    // Switch after the integrated website form is verified in production.
    var formUrl = (props.getProperty('FEEDBACK_LINK_ON_SITE') === 'true'
      ? c.siteUrl.replace(/\/html\/[^/]*$/, '/html/csw-feedback.html') + '?booking='
      : deployment + '?view=feedback&booking=') + encodeURIComponent(r.id);
    var result = { sent: 0, alreadySent: 0, submitted: 0, uncertain: 0, pending: 0 };
    presenters_(r).forEach(function (presenter) {
      if (feedbackRead_(feedbackKey_(r.id, presenter.email))) { result.submitted++; return; }
      var key = 'feedback-mail:' + digest_(r.id + ':' + presenter.email);
      var prior = feedbackRead_(key);
      if (prior) { result[prior.status === 'sent' ? 'alreadySent' : 'uncertain']++; return; }
      if (quota < 1) { result.pending++; return; }
      var at = new Date().toISOString();
      feedbackStore_(key, { status: 'sending', at: at, bookingId: r.id, email: presenter.email });
      quota--;
      try {
        MailApp.sendEmail({
          to: presenter.email, replyTo: organizerEmail_(), name: 'CS Wednesdays',
          subject: 'CS Wednesday: your reflection and slides',
          body: 'Hi ' + presenter.name + ',\n\nThank you for presenting "' + r.topic + '" at CS Wednesday on ' + r.date + '! ' +
            'Please fill out the short reflection and upload your PDF or PowerPoint slides.\n\n' +
            formUrl +
            '\n\nUse your school email to open your presentation. If someone in your group has already uploaded the slides, ' +
            'you only need to complete your own reflection.\n\nThank you,\nCSHS'
        });
        feedbackStore_(key, { status: 'sent', at: at, bookingId: r.id, email: presenter.email });
        result.sent++;
      } catch (e) {
        // Keep the original sending marker if recording the outcome also fails; never resend an uncertain delivery.
        try { feedbackStore_(key, { status: 'unknown', at: at, bookingId: r.id, email: presenter.email }); }
        catch (_) {}
        result.uncertain++;
        console.error('Feedback email needs review for booking ' + r.id);
      }
    });
    return result;
  });
}
function runPresentationFeedback_() {
  // Retained for older installed triggers. Only the verified owner's website action may send these emails.
  return 'To email presenters, click Send post-Wednesday form on the website.';
}
