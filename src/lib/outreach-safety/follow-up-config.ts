export function getFollowUpRunnerSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.FOLLOWUP_RUNNER_ENABLED !== "1") return null;
  const secret = env.FOLLOWUP_RUNNER_SECRET?.trim() ?? "";
  const size = Buffer.byteLength(secret);
  return size >= 32 && size <= 500 ? secret : null;
}
