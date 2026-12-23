// Modular Track & Consolidated Reporting APIs (mounted under /api/staff)
// Changes: Added Admin Export All Tracks (PDF & Excel .xlsx), consolidated summary/export, bulk report sharing, and per-track Excel (.xlsx) export while preserving Track Chair isolation and /my-reports array shape.
const express = require('express');
const { requireStaff } = require('../lib/auth');
const { text, httpError } = require('../lib/validate');
const users = require('../lib/users');
const { logActivity } = require('../lib/activityLogger');
const { createNotification } = require('../lib/notifications');
const { generateTrackReportPdf, generateConsolidatedReportPdf } = require('../lib/pdfGenerator');
const { generateTrackReportXlsx } = require('../lib/xlsxGenerator');
const trackReports = require('../lib/trackReports');
const mailer = require('../lib/mailer');

const router = express.Router();
const admin = requireStaff('admin');
const trackChair = requireStaff('track_chair', 'admin');

function parseReportFilters(query = {}) {
  return {
    trackIds: query.trackIds || query.trackId || '',
    status: text(query.status, 60),
    reviewerStatus: text(query.reviewerStatus, 40),
    hasFullPaper: text(query.hasFullPaper, 10),
    q: text(query.q, 200)
  };
}

function dispatchEmailSafe(fn, ...args) {
  try {
    Promise.resolve(fn(...args)).catch(err => {
      console.error('[staffReports] Email dispatch error:', err?.message || err);
    });
  } catch (err) {
    console.error('[staffReports] Email setup error:', err?.message || err);
  }
}

router.get('/track-reports', admin, (req, res) => {
  const reports = trackReports.buildAllTrackReports();
  res.json(reports);
});

router.get('/track-reports/all/pdf', admin, async (req, res, next) => {
  try {
    const filters = parseReportFilters(req.query);
    const consolidated = trackReports.buildConsolidatedReportForUser(req.user, { ...filters, trackIds: '' });
    const pdfBuf = await generateConsolidatedReportPdf(consolidated);

    logActivity({
      actor: req.user,
      action: 'export_all_tracks_report_pdf',
      targetType: 'report',
      targetId: 'all_tracks',
      details: `Admin ${req.user.username} exported All Tracks PDF report (${consolidated.stats.totalTracks} tracks, ${consolidated.stats.totalPapers} papers)`
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="SITED2027-All-Tracks-Report.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/track-reports/all/xlsx', admin, async (req, res, next) => {
  try {
    const filters = parseReportFilters(req.query);
    const consolidated = trackReports.buildConsolidatedReportForUser(req.user, { ...filters, trackIds: '' });
    const xlsxBuf = generateTrackReportXlsx(consolidated);

    logActivity({
      actor: req.user,
      action: 'export_all_tracks_report_xlsx',
      targetType: 'report',
      targetId: 'all_tracks',
      details: `Admin ${req.user.username} exported All Tracks Excel (.xlsx) report (${consolidated.stats.totalTracks} tracks, ${consolidated.stats.totalPapers} papers)`
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="SITED2027-All-Tracks-Report.xlsx"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(xlsxBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/track-chair/my-reports', trackChair, (req, res) => {
  const reports = trackReports.buildReportsForChairUser(req.user);
  res.json(reports);
});

router.get('/track-chair/consolidated-report', trackChair, (req, res) => {
  const filters = parseReportFilters(req.query);
  const consolidated = trackReports.buildConsolidatedReportForUser(req.user, filters);
  res.json(consolidated);
});

router.get('/reports/summary', trackChair, (req, res) => {
  const filters = parseReportFilters(req.query);
  const consolidated = trackReports.buildConsolidatedReportForUser(req.user, filters);
  res.json(consolidated);
});

router.get('/reports/export', trackChair, async (req, res, next) => {
  try {
    const format = String(req.query?.format || 'pdf').trim().toLowerCase();
    if (!['pdf', 'xlsx'].includes(format)) {
      throw httpError(400, 'Invalid export format. Use "pdf" or "xlsx".');
    }
    const filters = parseReportFilters(req.query);
    const consolidated = trackReports.buildConsolidatedReportForUser(req.user, filters);

    const scopeSlug = consolidated.scope === 'all'
      ? 'All-Tracks'
      : consolidated.scope === 'assigned'
        ? 'Assigned-Tracks'
        : `Track-${consolidated.tracks[0]?.trackNo || 'Filtered'}`;

    logActivity({
      actor: req.user,
      action: `export_consolidated_report_${format}`,
      targetType: 'report',
      targetId: scopeSlug,
      details: `${req.user.role} ${req.user.username} exported ${format.toUpperCase()} report (${consolidated.stats.totalTracks} tracks, ${consolidated.stats.totalPapers} papers)`
    });

    if (format === 'xlsx') {
      const xlsxBuf = generateTrackReportXlsx(consolidated);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="SITED2027-${scopeSlug}-Report.xlsx"`);
      res.setHeader('Cache-Control', 'no-store');
      return res.send(xlsxBuf);
    }

    const pdfBuf = await generateConsolidatedReportPdf(consolidated);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="SITED2027-${scopeSlug}-Report.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.post('/track-reports/share-bulk', admin, (req, res) => {
  const note = text(req.body?.note, 2000);
  const requestedIds = Array.isArray(req.body?.trackIds)
    ? req.body.trackIds.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  const allUsers = users.getUsers();
  const allReports = trackReports.buildAllTrackReports();

  const targetReports = requestedIds.length
    ? allReports.filter(r => requestedIds.includes(r.trackId))
    : allReports.filter(r => r.active !== false);

  const results = [];
  for (const rep of targetReports) {
    const track = trackReports.resolveTrackByIdOrSlug(rep.trackId);
    if (!track) continue;
    const chairInfo = trackReports.resolveTrackChairs(track, allUsers);
    const share = trackReports.saveShareRecord(track, {
      sharedBy: req.user.username,
      sharedByName: req.user.name || req.user.username,
      sharedToUsernames: chairInfo.chairUsernames,
      sharedToNames: chairInfo.chairNames,
      note,
      summarySnapshot: {
        totalAuthors: rep.stats.totalAuthors,
        totalPapers: rep.stats.totalPapers,
        completedReviews: rep.stats.completedReviews,
        pendingReviews: rep.stats.pendingReviews
      }
    });

    const trackLabel = track.no ? `Track ${track.no}: ${track.title}` : track.title;
    const actionVerb = share.isUpdate ? 'updated and re-shared' : 'shared';
    for (const chairUser of chairInfo.chairs) {
      createNotification({
        recipient: chairUser.username,
        title: `${share.isUpdate ? 'Track Report Updated' : 'Track Report Shared'}: ${trackLabel}`,
        message: `${req.user.name || 'Conference Admin'} ${actionVerb} your live track report (${rep.stats.totalPapers} papers, ${rep.stats.totalAuthors} authors).${note ? ` Note: ${note}` : ''}`,
        link: '/dashboard?tcSection=report',
        type: 'info'
      });
      const fullUser = allUsers.find(u => String(u.username || '').toLowerCase() === String(chairUser.username || '').toLowerCase());
      if (fullUser) {
        dispatchEmailSafe(mailer.notifyTrackReportShared, {
          track,
          report: rep,
          share,
          recipientUser: fullUser
        });
      }
    }
    results.push({ trackId: track.id, isUpdate: share.isUpdate, recipients: chairInfo.chairNames });
  }

  logActivity({
    actor: req.user,
    action: 'bulk_share_track_reports',
    targetType: 'track_report',
    targetId: `${results.length}_tracks`,
    details: `Admin bulk shared ${results.length} track report(s)`
  });

  res.json({
    ok: true,
    sharedCount: results.length,
    results,
    message: `Shared ${results.length} track report(s) with assigned Track Chair(s).`
  });
});

router.get('/track-reports/:trackId', trackChair, (req, res) => {
  const track = trackReports.resolveTrackByIdOrSlug(req.params.trackId);
  if (!track) throw httpError(404, 'Track not found.');
  if (!trackReports.userIsChairOfTrack(req.user, track)) {
    throw httpError(403, 'Access denied: you may only view reports for your assigned track.');
  }
  const report = trackReports.buildTrackReport(track);
  res.json(report);
});

router.get('/track-reports/:trackId/pdf', trackChair, async (req, res, next) => {
  try {
    const track = trackReports.resolveTrackByIdOrSlug(req.params.trackId);
    if (!track) throw httpError(404, 'Track not found.');
    if (!trackReports.userIsChairOfTrack(req.user, track)) {
      throw httpError(403, 'Access denied: you may only download reports for your assigned track.');
    }

    const report = trackReports.buildTrackReport(track);
    const pdfBuf = await generateTrackReportPdf(report);
    const safeTrackNo = String(track.no || track.id || 'track').replace(/[^a-zA-Z0-9_-]/g, '');

    logActivity({
      actor: req.user,
      action: 'download_track_report_pdf',
      targetType: 'track',
      targetId: track.id,
      details: `${req.user.role} ${req.user.username} downloaded PDF report for ${track.title}`
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="SITED2027-Track-${safeTrackNo}-Report.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuf);
  } catch (err) {
    next(err);
  }
});

router.get('/track-reports/:trackId/xlsx', trackChair, async (req, res, next) => {
  try {
    const track = trackReports.resolveTrackByIdOrSlug(req.params.trackId);
    if (!track) throw httpError(404, 'Track not found.');
    if (!trackReports.userIsChairOfTrack(req.user, track)) {
      throw httpError(403, 'Access denied: you may only download reports for your assigned track.');
    }

    const report = trackReports.buildTrackReport(track);
    const xlsxBuf = generateTrackReportXlsx(report);
    const safeTrackNo = String(track.no || track.id || 'track').replace(/[^a-zA-Z0-9_-]/g, '');

    logActivity({
      actor: req.user,
      action: 'download_track_report_xlsx',
      targetType: 'track',
      targetId: track.id,
      details: `${req.user.role} ${req.user.username} downloaded Excel report for ${track.title}`
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="SITED2027-Track-${safeTrackNo}-Report.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(xlsxBuf);
  } catch (err) {
    next(err);
  }
});

router.post('/track-reports/:trackId/share', admin, (req, res) => {
  const track = trackReports.resolveTrackByIdOrSlug(req.params.trackId);
  if (!track) throw httpError(404, 'Track not found.');

  const note = text(req.body?.note, 2000);
  const allUsers = users.getUsers();
  const chairInfo = trackReports.resolveTrackChairs(track, allUsers);
  const reportBeforeShare = trackReports.buildTrackReport(track, { allUsers });

  const share = trackReports.saveShareRecord(track, {
    sharedBy: req.user.username,
    sharedByName: req.user.name || req.user.username,
    sharedToUsernames: chairInfo.chairUsernames,
    sharedToNames: chairInfo.chairNames,
    note,
    summarySnapshot: {
      totalAuthors: reportBeforeShare.stats.totalAuthors,
      totalPapers: reportBeforeShare.stats.totalPapers,
      completedReviews: reportBeforeShare.stats.completedReviews,
      pendingReviews: reportBeforeShare.stats.pendingReviews
    }
  });

  const actionVerb = share.isUpdate ? 'updated and re-shared' : 'shared';
  const trackLabel = track.no ? `Track ${track.no}: ${track.title}` : track.title;

  for (const chairUser of chairInfo.chairs) {
    createNotification({
      recipient: chairUser.username,
      title: `${share.isUpdate ? 'Track Report Updated' : 'Track Report Shared'}: ${trackLabel}`,
      message: `${req.user.name || 'Conference Admin'} ${actionVerb} your live track report (${reportBeforeShare.stats.totalPapers} papers, ${reportBeforeShare.stats.totalAuthors} authors).${note ? ` Note: ${note}` : ''}`,
      link: '/dashboard?tcSection=report',
      type: 'info'
    });

    const fullUser = allUsers.find(u => String(u.username || '').toLowerCase() === String(chairUser.username || '').toLowerCase());
    if (fullUser) {
      dispatchEmailSafe(mailer.notifyTrackReportShared, {
        track,
        report: reportBeforeShare,
        share,
        recipientUser: fullUser
      });
    }
  }

  logActivity({
    actor: req.user,
    action: share.isUpdate ? 'reshare_track_report' : 'share_track_report',
    targetType: 'track_report',
    targetId: track.id,
    details: `Admin ${actionVerb} track report for ${track.title} with ${chairInfo.chairNames.join(', ') || 'Track Chair'}`
  });

  const refreshedReport = trackReports.buildTrackReport(track, { allUsers });
  res.json({
    ok: true,
    isUpdate: share.isUpdate,
    share,
    recipients: chairInfo.chairNames,
    message: chairInfo.chairs.length
      ? `Track report ${actionVerb} with ${chairInfo.chairNames.join(', ')}.`
      : `Track report ${actionVerb} in portal (no active Track Chair account email linked yet).`,
    report: refreshedReport
  });
});

module.exports = router;
