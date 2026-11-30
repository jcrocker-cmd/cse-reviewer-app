// Secrets for Ask AI. Online they are set with `npx wrangler secret put GROQ_API_KEY`
// and `npx wrangler secret put AI_PASSCODE`; locally they live in .dev.vars (git-ignored).
// The values never go into git. Both are optional here so the app still runs without them
// (Ask AI then answers "not set up").
interface Env {
  GROQ_API_KEY?: string;
  AI_PASSCODE?: string;
}
