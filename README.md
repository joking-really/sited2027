# SITED 2027 Conference Portal

Website and paper-handling portal for **SITED 2027**, the 1st International Conference on Science, Innovation, Technology, Engineering and Development, at Punjab Tianjin University of Technology, Lahore (8–9 April 2027).

Built by Arslan Tahir with Node.js, Express and Multer.

## Run it

```bash
npm install
cp .env.example .env      # then edit the passwords
npm run seed              # optional: 7 fictional demo papers at every stage
npm start                 # http://localhost:3000 (or the PORT in .env)
```

Node 20.12 or newer is required. `npm run dev` restarts the server when code changes. `npm test` runs the end-to-end API test.

## Try it

| What | Where | Details |
|------|-------|---------|
| Submit an abstract | `/submit` | Use the Abstract Template from `/guidelines` |
| Track a paper | `/tracker` | Demo: `SITED27-0005` + `mei.lin@example.edu.cn` |
| Committee dashboard | `/login` | `admin` + `ADMIN_PASSWORD` from `.env` |
| Reviewer workspace | `/login` | `reviewer1`–`reviewer3` + passwords from `.env` |

## Folders

```
server.js            app, security headers, page assembly, errors
routes/              submissions (authors), auth (staff sign-in), staff (dashboard API)
lib/                 conference facts, JSON store, uploads, auth, validation
public/              pages, style.css, theme.js, page scripts, partials/, downloads/
data/                submissions.json
uploads/             uploaded files (not publicly served)
scripts/seed.js      demo data
test/api.test.js     end-to-end test
```

See `../product1.md`, `../design1.md` and `../rules1.md` for the specification, design system and security rules.
