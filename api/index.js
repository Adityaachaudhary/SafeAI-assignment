// Vercel serverless entry point. Vercel serves public/ as static files and
// rewrites every /api/* request here (see vercel.json). The data is loaded and
// cleaned once per warm function instance, then reused across requests.
import { createHandler } from '../src/server.js';

export default createHandler();
