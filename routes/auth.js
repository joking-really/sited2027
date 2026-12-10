const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const auth = require('../lib/auth');
const users = require('../lib/users');
const { text, isEmail, httpError } = require('../lib/validate');
const { logActivity } = require('../lib/activityLogger');
const { getNotificationsForUser, markAsRead, markAllAsRead, createNotification } = require('../lib/notifications');

const router = express.Router();

router.post('/login', (req, res) => {
  if (auth.isLocked(req.ip)) {
    throw httpError(429, 'Too many failed login attempts. Please wait 15 minutes and try again.');
  }

  const username = text(req.body?.username || req.body?.identifier, 120);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = text(req.body?.role || req.body?.requestedRole, 30); // 'author' | 'track_chair' | 'reviewer' | 'admin' | ''

  if (!username || !password) {
    throw httpError(400, 'Please enter both your username/email and password.');
  }

  const account = auth.findAccount(username, password, role);
  if (!account) {
    auth.noteFailure(req.ip);
    throw httpError(401, "Invalid credentials. Please verify your username/email and password.");
  }

  auth.clearFailures(req.ip);
  auth.startSession(res, account, req);

  logActivity({
    actor: account,
    action: 'login',
    targetType: 'user',
    targetId: account.username,
    details: `${account.name || account.username} signed in as ${account.role.replace('_', ' ')}`
  });

  res.json({
    ok: true,
    username: account.username,
    role: account.role,
    user: {
      username: account.username,
      role: account.role,
      name: account.name || account.username,
      email: account.email || '',
      tracks: account.tracks || (account.track ? [account.track] : []),
      affiliation: account.affiliation || '',
      department: account.department || ''
    }
  });
});

const PUBLIC_ROLES = ['author'];

function handleRegistration(req, res, forcedRole = null) {
  const b = req.body || {};
  const reqRole = text(b.role, 30);
  const sessionUser = auth.readSession(req);
  const effectiveRole = (forcedRole || reqRole || 'author').toLowerCase();

  // Reject public self-registration with admin role for security
  if (effectiveRole === 'admin' && (!sessionUser || sessionUser.role !== 'admin')) {
    throw httpError(403, 'Administrator accounts cannot be created via public registration.');
  }

  // Reject public self-registration for track_chair and reviewer roles
  if (['track_chair', 'reviewer'].includes(effectiveRole) && (!sessionUser || sessionUser.role !== 'admin')) {
    throw httpError(403, 'Registration for track_chair and reviewer roles requires administrator authorization.');
  }

  const name = text(b.name, 120);
  const email = text(b.email, 254).toLowerCase();
  const affiliation = text(b.affiliation, 200);
  const department = text(b.department || '', 120);
  const country = text(b.country, 80) || 'Pakistan';
  const password = typeof b.password === 'string' ? b.password : '';
  const confirmPassword = typeof b.confirmPassword === 'string' ? b.confirmPassword : '';
  const track = text(b.track || '', 200);
  const tracks = Array.isArray(b.tracks) ? b.tracks.map(t => text(t, 200)).filter(Boolean) : (track ? [track] : []);

  let role = effectiveRole;
  if (sessionUser && sessionUser.role === 'admin') {
    const VALID_ROLES = ['author', 'track_chair', 'reviewer', 'admin'];
    role = VALID_ROLES.includes(effectiveRole) ? effectiveRole : 'author';
  } else {
    if (!PUBLIC_ROLES.includes(role)) {
      role = 'author';
    }
  }

  if (!name || name.length < 2) throw httpError(400, 'Please provide your full name.');
  if (!isEmail(email)) throw httpError(400, 'Please provide a valid email address.');
  if (role !== 'author' && (!affiliation || affiliation.length < 2)) throw httpError(400, 'Please provide your university or organization affiliation.');
  if (!password || password.length < 6) throw httpError(400, 'Password must be at least 6 characters long.');
  if (password !== confirmPassword) throw httpError(400, 'Passwords do not match. Please re-enter.');

  // Auto-generate username from email prefix or validate provided username
  let username;
  if (b.username && String(b.username).trim()) {
    username = text(b.username, 50).trim().toLowerCase();
    if (users.findUser(username)) {
      throw httpError(400, 'Username already exists. Please choose another username.');
    }
  } else {
    const rawUser = text(email.split('@')[0], 50).replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || role;
    username = rawUser;
    let counter = 1;
    while (users.findUser(username)) {
      username = `${rawUser}${counter++}`;
    }
  }

  const user = users.createUser({
    username,
    email,
    password,
    name,
    role,
    affiliation,
    department,
    country,
    tracks,
    track: tracks[0] || ''
  });

  if (!sessionUser) {
    auth.startSession(res, user, req);
  }

  logActivity({
    actor: sessionUser || user,
    action: 'register',
    targetType: 'user',
    targetId: user.username,
    details: `New ${role.replace('_', ' ')} registered: ${user.name} (${user.email})`
  });

  createNotification({
    recipient: 'admin',
    title: `New ${role.replace('_', ' ')} Registered`,
    message: `${user.name} (${user.email}) registered as ${role.replace('_', ' ')}.`,
    link: '/dashboard?tab=users',
    type: 'info',
    details: { Username: user.username, Email: user.email, Role: role }
  });

  createNotification({
    recipient: user.username,
    email: user.email,
    title: 'Welcome to SITED 2027!',
    message: `Your account has been created with role ${role.replace('_', ' ')}. Welcome to your workspace.`,
    link: '/dashboard',
    type: 'success',
    details: { Username: user.username, Role: role }
  });

  res.status(201).json({ ok: true, user });
}

// Multi-role signup endpoint for all roles (author, track_chair, reviewer, admin)
router.post('/register', (req, res) => {
  handleRegistration(req, res, null);
});

// Dedicated author registration endpoint (forces author role for backward compatibility)
router.post('/register-author', (req, res) => {
  handleRegistration(req, res, 'author');
});

router.post('/logout', (req, res) => {
  const user = auth.readSession(req);
  if (user) {
    logActivity({
      actor: user,
      action: 'logout',
      targetType: 'user',
      targetId: user.username,
      details: `${user.name || user.username} signed out`
    });
  }
  auth.endSession(res);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Not signed in.');
  res.json(user);
});

router.post('/change-password', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');
  const oldPassword = typeof req.body?.oldPassword === 'string' ? req.body.oldPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!oldPassword || !newPassword) {
    throw httpError(400, 'Please provide both current and new passwords.');
  }

  users.changePassword(user.username, oldPassword, newPassword);

  logActivity({
    actor: user,
    action: 'change_password',
    targetType: 'user',
    targetId: user.username,
    details: `${user.name || user.username} updated their password`
  });

  createNotification({
    recipient: user.username,
    email: user.email,
    title: 'Password Updated',
    message: 'Your SITED 2027 portal password was updated successfully.',
    link: '/login',
    type: 'info'
  });

  res.json({ ok: true, message: 'Password updated successfully.' });
});

router.post('/forgot-password', (req, res) => {
  const email = text(req.body?.email, 254).toLowerCase();
  if (!email || !isEmail(email)) {
    throw httpError(400, 'Please enter a valid email address.');
  }

  const resetData = users.generateResetToken(email);
  if (resetData) {
    createNotification({
      recipient: resetData.username,
      email: resetData.email,
      title: 'Password Reset Request',
      message: `A password reset token was requested for your SITED 2027 account. Use token: ${resetData.token}`,
      link: '/login',
      type: 'warning',
      details: { Username: resetData.username, 'Reset Token': resetData.token }
    });
    logActivity({
      actor: { username: resetData.username, role: 'system' },
      action: 'forgot_password_request',
      targetType: 'user',
      targetId: resetData.username,
      details: `Password reset requested for ${email}`
    });
  }

  // Always return success for security (prevent email enumeration)
  res.json({
    ok: true,
    message: 'If an account with that email exists, password reset instructions have been generated.',
    // For demo/testing convenience, include token in response if available:
    token: resetData ? resetData.token : null
  });
});

router.post('/reset-password', (req, res) => {
  const token = text(req.body?.token, 100);
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!token || !newPassword) {
    throw httpError(400, 'Reset token and new password are required.');
  }

  const targetUser = users.getUsers().find(u => u.resetToken === token && u.resetExpires > Date.now());
  users.resetPasswordWithToken(token, newPassword);
  if (targetUser) {
    createNotification({
      recipient: targetUser.username,
      email: targetUser.email,
      title: 'Password Reset Successful',
      message: 'Your SITED 2027 account password has been reset successfully. You can now sign in.',
      link: '/login',
      type: 'success'
    });
  }
  res.json({ ok: true, message: 'Your password has been reset successfully. You can now sign in.' });
});

const AVATARS_DIR = path.resolve(__dirname, '..', 'public', 'images', 'avatars');
if (!fs.existsSync(AVATARS_DIR)) fs.mkdirSync(AVATARS_DIR, { recursive: true });

const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, AVATARS_DIR),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
    const cleanUser = String(req.user?.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
    cb(null, `${cleanUser}_${Date.now()}${ext}`);
  }
});

const uploadAvatar = multer({
  storage: avatarStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
    const ext = (path.extname(file.originalname) || '').toLowerCase();
    if (allowed.includes(ext) || (file.mimetype && file.mimetype.startsWith('image/'))) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (.jpg, .jpeg, .png, .webp, .gif) are allowed for profile pictures.'));
    }
  }
});

router.get('/profile', (req, res) => {
  const sessionUser = auth.readSession(req);
  if (!sessionUser) throw httpError(401, 'Please sign in first.');
  const full = users.findUser(sessionUser.username) || sessionUser;
  const { password, ...safe } = full;
  res.json({
    ...safe,
    avatar: safe.avatar || sessionUser.avatar || '',
    role: sessionUser.role,
    username: sessionUser.username
  });
});

function handleProfileUpdate(req, res) {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');

  const b = req.body || {};
  const changes = {};
  if (b.name) changes.name = text(b.name, 120);
  if (b.email && isEmail(b.email)) changes.email = text(b.email, 254).toLowerCase();
  if (b.affiliation !== undefined) changes.affiliation = text(b.affiliation, 200);
  if (b.department !== undefined) changes.department = text(b.department, 150);
  if (b.title !== undefined) changes.title = text(b.title, 50);
  if (b.country !== undefined) changes.country = text(b.country, 80);
  if (b.scholarUrl !== undefined) changes.scholarUrl = text(b.scholarUrl, 300);

  const updated = users.updateUser(user.username, changes) || { ...user, ...changes };
  auth.startSession(res, updated, req);

  logActivity({
    actor: user,
    action: 'update_profile',
    targetType: 'user',
    targetId: user.username,
    details: `${user.name || user.username} updated profile information`
  });

  res.json({ ok: true, user: updated, ...updated });
}

router.put('/profile', handleProfileUpdate);
router.post('/profile', handleProfileUpdate);

router.post('/profile/picture', (req, res, next) => {
  const user = auth.readSession(req);
  if (!user) return next(httpError(401, 'Please sign in first.'));
  req.user = user;

  uploadAvatar.single('picture')(req, res, err => {
    if (err) return next(httpError(400, err.message));
    if (!req.file) return next(httpError(400, 'Please select an image file to upload.'));

    const avatarUrl = `/images/avatars/${req.file.filename}`;
    const updated = users.updateUser(user.username, { avatar: avatarUrl }) || { ...user, avatar: avatarUrl };
    auth.startSession(res, updated, req);

    logActivity({
      actor: user,
      action: 'update_avatar',
      targetType: 'user',
      targetId: user.username,
      details: `${user.name || user.username} updated profile picture`
    });

    res.json({ ok: true, avatar: avatarUrl, user: updated });
  });
});

router.delete('/profile/picture', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');

  const updated = users.updateUser(user.username, { avatar: '' }) || { ...user, avatar: '' };
  auth.startSession(res, updated, req);

  logActivity({
    actor: user,
    action: 'remove_avatar',
    targetType: 'user',
    targetId: user.username,
    details: `${user.name || user.username} removed profile picture`
  });

  res.json({ ok: true, avatar: '', user: updated });
});

// Notifications
router.get('/notifications', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');
  const list = getNotificationsForUser(user);
  res.json(list);
});

router.post('/notifications/:id/read', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');
  markAsRead(req.params.id, user);
  res.json({ ok: true });
});

router.post('/notifications/read-all', (req, res) => {
  const user = auth.readSession(req);
  if (!user) throw httpError(401, 'Please sign in first.');
  const marked = markAllAsRead(user);
  res.json({ ok: true, count: marked });
});

module.exports = router;
