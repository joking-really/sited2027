const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeWriteJsonSync } = require('./fsSafe');

const DATA_DIR = path.resolve(__dirname, '..', process.env.DATA_DIR || 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const DELETED_DEFAULTS_FILE = path.join(DATA_DIR, 'deleted_default_users.json');

function getDeletedDefaultUsernames() {
  try {
    if (!fs.existsSync(DELETED_DEFAULTS_FILE)) return new Set();
    const raw = JSON.parse(fs.readFileSync(DELETED_DEFAULTS_FILE, 'utf8'));
    return new Set(Array.isArray(raw) ? raw.map(x => String(x).trim().toLowerCase()) : []);
  } catch {
    return new Set();
  }
}

function saveDeletedDefaultUsernames(set) {
  safeWriteJsonSync(DELETED_DEFAULTS_FILE, [...set]);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(stored, password) {
  if (!stored) return false;
  if (!stored.includes(':')) {
    // Plaintext / SHA256 fallback for compatibility
    const a = crypto.createHash('sha256').update(String(stored)).digest();
    const b = crypto.createHash('sha256').update(String(password)).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const [salt, key] = stored.split(':');
  const testHash = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(testHash, 'hex'));
}

const DEFAULT_USERS = [
  {
    username: 'admin',
    email: 'admin@ptut.edu.pk',
    password: hashPassword('cited-admin-2027'),
    name: 'Conference Administrator',
    role: 'admin',
    affiliation: 'Punjab Tianjin University of Technology (PTUT), Lahore',
    department: 'Conference Secretariat',
    title: 'Prof.',
    country: 'Pakistan',
    active: true,
    createdAt: new Date().toISOString()
  },
  {
    username: 'author1',
    email: 'author@ptut.edu.pk',
    password: hashPassword('author-pass-27'),
    name: 'Dr. Bilal Ahmed',
    role: 'author',
    affiliation: 'Department of Civil Engineering Technology, PTUT Lahore',
    department: 'Civil Engineering Technology',
    title: 'Dr.',
    country: 'Pakistan',
    active: true,
    createdAt: new Date().toISOString()
  },
  {
    username: 'chair_ai',
    email: 'z.mushtaq@ptut.edu.pk',
    password: hashPassword('chair-pass-27'),
    name: 'Dr. Zaigham Mushtaq',
    role: 'track_chair',
    affiliation: 'PTUT Lahore',
    department: 'Computer Science & Software Engineering',
    title: 'Dr.',
    country: 'Pakistan',
    tracks: ['1. Artificial Intelligence, Computing & Digital Technologies'],
    active: true,
    createdAt: new Date().toISOString()
  },
  {
    username: 'chair_civil',
    email: 'usman.rashid@ptut.edu.pk',
    password: hashPassword('chair-pass-27'),
    name: 'Prof. Dr. Muhammad Usman Rashid',
    role: 'track_chair',
    affiliation: 'PTUT Lahore',
    department: 'Civil & Environmental Engineering',
    title: 'Prof. Dr.',
    country: 'Pakistan',
    tracks: ['5. Civil Engineering, Construction & Infrastructure Technologies'],
    active: true,
    createdAt: new Date().toISOString()
  },
  {
    username: 'reviewer1',
    email: 'm.imran@ptut.edu.pk',
    password: hashPassword('review-one-27'),
    name: 'Dr. Muhammad Imran',
    role: 'reviewer',
    affiliation: 'PTUT Lahore',
    department: 'Computer Science & IT',
    title: 'Dr.',
    country: 'Pakistan',
    track: '1. Artificial Intelligence, Computing & Digital Technologies',
    tracks: ['1. Artificial Intelligence, Computing & Digital Technologies'],
    scholarUrl: 'https://scholar.google.com/citations?user=mimran',
    active: true,
    createdAt: new Date().toISOString()
  },
  {
    username: 'reviewer2',
    email: 'saima.munir@ptut.edu.pk',
    password: hashPassword('review-two-27'),
    name: 'Dr. Saima Munir',
    role: 'reviewer',
    affiliation: 'PTUT Lahore',
    department: 'Civil Engineering Technology',
    title: 'Dr.',
    country: 'Pakistan',
    track: '5. Civil Engineering, Construction & Infrastructure Technologies',
    tracks: ['5. Civil Engineering, Construction & Infrastructure Technologies'],
    scholarUrl: 'https://scholar.google.com/citations?user=smunir',
    active: true,
    createdAt: new Date().toISOString()
  }
];

function getUsers() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(USERS_FILE)) {
    saveUsers(DEFAULT_USERS);
    return DEFAULT_USERS;
  }
  try {
    const list = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    if (!Array.isArray(list) || list.length === 0) {
      saveUsers(DEFAULT_USERS);
      return DEFAULT_USERS;
    }
    // Ensure default users exist unless explicitly deleted by an administrator
    const deletedDefaults = getDeletedDefaultUsernames();
    let updated = false;
    for (const def of DEFAULT_USERS) {
      const defUsername = String(def.username || '').trim().toLowerCase();
      if (deletedDefaults.has(defUsername)) continue;
      const defEmail = String(def.email || '').trim().toLowerCase();
      const existing = list.find(u => {
        const uUsername = String(u.username || '').trim().toLowerCase();
        const uEmail = String(u.email || '').trim().toLowerCase();
        return (defUsername && uUsername === defUsername) || (defEmail && uEmail === defEmail);
      });
      if (!existing) {
        list.push(def);
        updated = true;
      }
    }
    if (updated) saveUsers(list);
    return list;
  } catch (err) {
    console.error('Could not read users.json:', err.message);
    return DEFAULT_USERS;
  }
}

function saveUsers(users) {
  safeWriteJsonSync(USERS_FILE, users);
}

function findUser(identifier) {
  if (!identifier) return null;
  const id = String(identifier).trim().toLowerCase();
  const users = getUsers();
  return users.find(u => u.username.toLowerCase() === id || (u.email && u.email.toLowerCase() === id)) || null;
}

function createUser(userData) {
  const users = getUsers();
  const username = String(userData.username || '').trim().toLowerCase();
  const email = String(userData.email || '').trim().toLowerCase();

  if (!username) {
    const err = new Error('Username is required.');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  if (!email) {
    const err = new Error('Email address is required.');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  if (users.some(u => String(u.username || '').trim().toLowerCase() === username)) {
    const err = new Error('Username already exists. Please choose another username.');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  if (users.some(u => u.email && String(u.email).trim().toLowerCase() === email)) {
    const err = new Error('An account with this email address already exists. Please sign in instead.');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  const role = userData.role || 'author';
  const tracks = Array.isArray(userData.tracks) 
    ? userData.tracks 
    : (userData.track ? [userData.track] : []);

  const newUser = {
    username,
    email,
    password: hashPassword(userData.password),
    name: String(userData.name || '').trim(),
    role, // 'admin' | 'author' | 'track_chair' | 'reviewer'
    affiliation: String(userData.affiliation || '').trim(),
    department: String(userData.department || '').trim(),
    title: String(userData.title || '').trim(),
    country: String(userData.country || 'Pakistan').trim(),
    avatar: String(userData.avatar || '').trim(),
    track: String(userData.track || (tracks[0] || '')).trim(),
    tracks,
    scholarUrl: String(userData.scholarUrl || '').trim(),
    active: userData.active !== false,
    ...(userData.approved !== undefined ? { approved: Boolean(userData.approved) } : {}),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  users.push(newUser);
  saveUsers(users);

  const deletedDefaults = getDeletedDefaultUsernames();
  if (deletedDefaults.delete(username)) {
    saveDeletedDefaultUsernames(deletedDefaults);
  }

  const { password, ...safeUser } = newUser;
  return safeUser;
}

function deleteUser(username, { actorUsername } = {}) {
  const users = getUsers();
  const targetUsername = String(username || '').trim().toLowerCase();
  const idx = users.findIndex(u => String(u.username || '').trim().toLowerCase() === targetUsername);
  if (idx === -1) return null;

  const target = users[idx];
  if (actorUsername && targetUsername === String(actorUsername).trim().toLowerCase()) {
    const err = new Error('You cannot delete your own currently signed-in account.');
    err.status = 400;
    err.statusCode = 400;
    throw err;
  }

  if (target.role === 'admin') {
    const hasOtherActiveAdmin = users.some((u, i) => i !== idx && u.role === 'admin' && u.active !== false);
    if (!hasOtherActiveAdmin) {
      const err = new Error('Cannot delete the last active administrator account.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  users.splice(idx, 1);
  saveUsers(users);

  if (DEFAULT_USERS.some(def => String(def.username || '').trim().toLowerCase() === targetUsername)) {
    const deletedDefaults = getDeletedDefaultUsernames();
    deletedDefaults.add(targetUsername);
    saveDeletedDefaultUsernames(deletedDefaults);
  }

  const { password, resetToken, resetExpires, ...safeDeleted } = target;
  return safeDeleted;
}

function updateUser(username, changes, { actorUsername } = {}) {
  const users = getUsers();
  const targetUsername = String(username || '').trim().toLowerCase();
  const user = users.find(u => String(u.username || '').trim().toLowerCase() === targetUsername);
  if (!user) return null;

  const VALID_ROLES = ['admin', 'track_chair', 'reviewer', 'author'];
  if (changes.role !== undefined) {
    const cleanRole = String(changes.role).trim();
    if (!VALID_ROLES.includes(cleanRole)) {
      const err = new Error('Invalid user role selected.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  const nextRole = changes.role !== undefined ? String(changes.role).trim() : user.role;
  const nextActive = changes.active !== undefined ? Boolean(changes.active) : (user.active !== false);

  if (actorUsername && targetUsername === String(actorUsername).trim().toLowerCase()) {
    if (!nextActive) {
      const err = new Error('You cannot deactivate your own currently signed-in account.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
    if (user.role === 'admin' && nextRole !== 'admin') {
      const err = new Error('You cannot remove administrator privileges from your own currently signed-in account.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  if (actorUsername && user.role === 'admin' && (nextRole !== 'admin' || !nextActive)) {
    const hasOtherActiveAdmin = users.some(u => u !== user && u.role === 'admin' && u.active !== false);
    if (!hasOtherActiveAdmin) {
      const err = new Error('Cannot deactivate or demote the last active administrator account.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  let cleanUsername;
  if (changes.username !== undefined) {
    cleanUsername = String(changes.username).trim().toLowerCase();
    if (!cleanUsername) {
      const err = new Error('Username cannot be empty.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
    const usernameConflict = users.some(u =>
      u !== user &&
      String(u.username || '').trim().toLowerCase() === cleanUsername
    );
    if (usernameConflict) {
      const err = new Error('This username is already taken. Please choose another.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  let cleanEmail;
  if (changes.email !== undefined) {
    cleanEmail = String(changes.email).trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
    const emailConflict = users.some(u =>
      u !== user &&
      u.email &&
      String(u.email).trim().toLowerCase() === cleanEmail
    );
    if (emailConflict) {
      const err = new Error('An account with this email address already exists. Please sign in instead.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  if (changes.password !== undefined && String(changes.password) !== '') {
    if (String(changes.password).length < 6) {
      const err = new Error('Password must be at least 6 characters long.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
  }

  if (cleanUsername !== undefined) user.username = cleanUsername;
  if (cleanEmail !== undefined) user.email = cleanEmail;
  if (changes.name !== undefined) {
    const cleanName = String(changes.name).trim();
    if (!cleanName) {
      const err = new Error('Full name cannot be empty.');
      err.status = 400;
      err.statusCode = 400;
      throw err;
    }
    user.name = cleanName;
  }
  if (changes.role !== undefined) user.role = String(changes.role).trim();
  if (changes.affiliation !== undefined) user.affiliation = String(changes.affiliation).trim();
  if (changes.department !== undefined) user.department = String(changes.department).trim();
  if (changes.title !== undefined) user.title = String(changes.title).trim();
  if (changes.country !== undefined) user.country = String(changes.country).trim();
  if (changes.avatar !== undefined) user.avatar = String(changes.avatar).trim();
  if (changes.scholarUrl !== undefined) user.scholarUrl = String(changes.scholarUrl).trim();
  if (changes.active !== undefined) user.active = Boolean(changes.active);
  if (changes.approved !== undefined) user.approved = Boolean(changes.approved);
  if (changes.track !== undefined) user.track = String(changes.track).trim();
  if (changes.tracks !== undefined) {
    user.tracks = Array.isArray(changes.tracks)
      ? changes.tracks.map(t => String(t).trim()).filter(Boolean)
      : [String(changes.tracks).trim()].filter(Boolean);
    if (changes.track === undefined) {
      user.track = user.tracks[0] || '';
    }
  }
  if (changes.password) {
    user.password = hashPassword(changes.password);
  }
  user.updatedAt = new Date().toISOString();

  saveUsers(users);
  const { password, ...safeUser } = user;
  return safeUser;
}

function changePassword(username, oldPassword, newPassword) {
  const users = getUsers();
  const user = users.find(u => u.username.toLowerCase() === String(username).toLowerCase());
  if (!user) {
    const err = new Error('User not found.');
    err.status = 404;
    throw err;
  }
  if (!verifyPassword(user.password, oldPassword)) {
    const err = new Error('Current password is incorrect.');
    err.status = 400;
    throw err;
  }
  if (!newPassword || newPassword.length < 6) {
    const err = new Error('New password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }
  user.password = hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return true;
}

function setPasswordDirect(username, newPassword) {
  const users = getUsers();
  const user = users.find(u => u.username.toLowerCase() === String(username).toLowerCase());
  if (!user) {
    const err = new Error('User not found.');
    err.status = 404;
    throw err;
  }
  if (!newPassword || newPassword.length < 6) {
    const err = new Error('Password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }
  user.password = hashPassword(newPassword);
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return true;
}

function generateResetToken(email) {
  const users = getUsers();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = users.find(u => u.email && u.email.toLowerCase() === cleanEmail);
  if (!user) return null;

  const token = crypto.randomBytes(24).toString('hex');
  user.resetToken = token;
  user.resetExpires = Date.now() + 60 * 60 * 1000; // 1 hour
  saveUsers(users);
  return { token, email: user.email, username: user.username };
}

function resetPasswordWithToken(token, newPassword) {
  if (!token || !newPassword) {
    const err = new Error('Token and new password are required.');
    err.status = 400;
    throw err;
  }
  const users = getUsers();
  const user = users.find(u => u.resetToken === token && u.resetExpires > Date.now());
  if (!user) {
    const err = new Error('Invalid or expired password reset link. Please request a new one.');
    err.status = 400;
    throw err;
  }
  if (newPassword.length < 6) {
    const err = new Error('Password must be at least 6 characters long.');
    err.status = 400;
    throw err;
  }
  user.password = hashPassword(newPassword);
  user.resetToken = null;
  user.resetExpires = null;
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return true;
}

module.exports = {
  getUsers,
  saveUsers,
  findUser,
  createUser,
  updateUser,
  deleteUser,
  changePassword,
  setPasswordDirect,
  generateResetToken,
  resetPasswordWithToken,
  verifyPassword,
  hashPassword
};
