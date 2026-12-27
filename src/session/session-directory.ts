/** Pi's CLI reads this variable, but its SDK doesn't. `undefined` stands for Pi's default folder. */
export function getSessionDirectory(): string | undefined {
  return process.env.PI_CODING_AGENT_SESSION_DIR;
}
