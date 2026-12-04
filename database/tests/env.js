// Required first by every test file that loads the backend config. backend/src/config/env.js refuses to load in
// JWT mode without a JWT_SECRET of 32+ characters, so tests get a random one unless the shell already set one.
// dotenv never overrides a variable that is already set, so backend/.env's value is not used.
process.env.JWT_SECRET ||= require('node:crypto').randomBytes(32).toString('hex');
