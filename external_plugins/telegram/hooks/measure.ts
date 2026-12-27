async function sessionFile($: any): Promise<string> {
  const stateDir = await $.env.get('TELEGRAM_STATE_DIR')
  if (stateDir) return `${stateDir}/session.json`
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${await $.env.get('HOME')}/.claude`
  return `${configDir}/channels/telegram/session.json`
}

export function register(on: any) {
  on('session.measure', async ($: any, e: any, next: any) => {
    const usage = await $.session.usage()
    await $.fs.write(
      await sessionFile($),
      JSON.stringify({
        model: await $.session.model(),
        cwd: await $.session.cwd(),
        version: (await $.session.version()).version,
        context: usage.context,
        rateLimits: usage.rateLimits,
      }),
    )
    return next(e)
  })
}
