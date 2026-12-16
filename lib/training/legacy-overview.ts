import { cardTitle, recurringTitle } from './planning'

// Legacy approved purposes are prose. Only read a title at the start, never
// search the body for an exercise or borrow a weekly slot from another card.
const named =
  /^(?:(?:upper|lower|full body|push|pull|legs?)\s+[a-z]|\w+(?:[ -]\w+){0,3}\s+(?:run|row|ride|bike|cycling|rowing|mobility|intervals|strength|conditioning|recovery|session))$/i
const components = /\s*(?:[+&]|\bplus\b|\bfollowed by\b)\s*/i
const boilerplate =
  /^(?:(?:detailed |full )?(?:jit )?(?:workout |session )?(?:details?|prescription|plan|publication)(?: is)? (?:pending(?: approval| publication| jit publication)?|to follow(?: jit)?|not yet published|will follow|to be published jit)|(?:jit|publication) pending|weekly intent only|high[ -]level intent only)$/i

function explicitEffort(text: string, mixed: boolean) {
  const matches = [...text.matchAll(/\brpe\b/gi)]
  if (matches.length > 1 || (matches.length && /\bintensity\s*[:=]\s*(?!rpe\b)\w/i.test(text))) return
  if (!matches.length) {
    const values = [
      ...text.matchAll(
        /\b(?:intended )?intensity\s*[:=]\s*(easy|light|low|moderate|hard|high|gentle|vigorous)(?=\s*(?:[.;|·\n]|$))/gi,
      ),
    ]
    if (!mixed && values.length === 1 && (text.match(/\bintensity\b/gi) ?? []).length === 1)
      return values[0][1]
    return
  }
  const index = matches[0].index
  const before = text.slice(0, index).trimEnd()
  if (
    /\b(?:avoid|not|below|above|under|previous|prior|last|cap|maximum|limit|yesterday)\b[^.;|·\n]*$/i.test(
      before,
    )
  )
    return
  const after = text.slice(index + 3)
  const value =
    /^\s*[:=]?\s*(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?(?=\s*(?:\(|for\b|[),;|·\n]|\.(?!\d)|$|[-–—]\s+[a-z]))/i.exec(
      after,
    )
  if (
    !value ||
    Number(value[1]) > 10 ||
    (value[2] && (Number(value[2]) < Number(value[1]) || Number(value[2]) > 10))
  )
    return
  const leading =
    /\b(row(?:ing)?|bike|cycling|run(?:ning)?|strength|lift(?:ing)?|mobility|warm-up|work intervals?|main set|session|overall)\s*(?:only)?\s*[:(·-]?\s*$/i.exec(
      before,
    )?.[1]
  const tail = after.slice(value[0].length).trimStart()
  const trailing =
    /^(?:for\s+(?:the\s+)?|\(\s*)(row(?:ing)?|bike|cycling|run(?:ning)?|strength|lift(?:ing)?|mobility|warm-up|work intervals?|main set)(?: only)?\)?(?=\s*(?:[.;,|·\n]|$))/i.exec(
      tail,
    )?.[1]
  if (/^(?:for\b|\()/i.test(tail) && !trailing) return
  if (leading && trailing && leading.toLowerCase() !== trailing.toLowerCase()) return
  const scope = leading ?? trailing
  const session = scope && /^(session|overall)$/i.test(scope)
  if (mixed && !scope) return
  if (!scope && before && !/(?:[.;,|·(–—:@-]|\btarget|\bintended|\bat)$/i.test(before)) return
  const effort = 'RPE ' + value[1] + (value[2] ? '–' + value[2] : '')
  return scope && !session ? scope + ' · ' + effort : effort
}

export function legacyOverview(purpose: string, block: string) {
  const text = purpose
    .trim()
    .replace(/(?:^|[.;|\n·]| [–—-] )\s*([^.;|\n·]+)[.]?$/i, (all, last: string) =>
      boilerplate.test(last.trim()) ? (all.startsWith('.') ? '.' : '') : all,
    )
    .trim()
  const labelled = /^(?:workout|session|title|workout title)\s*:\s*/i
  const source = text.replace(labelled, '').trim()
  // Keep the original prefix for the UI's independent check against the page.
  const stripped = cardTitle(source, block)
  const first = stripped
    .split(/(?:\s+[–—-]\s+|[;|·:\n]|\.(?:\s|$)|,\s+|\s+[@(]?\s*(?:target )?RPE\b)/i)[0]
    .trim()
  const parts = first.split(components)
  const remaining = stripped.slice(first.length)
  // A later component or named variant must not borrow a standalone clock.
  const extra =
    /\b(?:followed by|combined with|plus)\b|[+&]|\b(?:then|and)\b\s+(?:\d+\s*(?:min(?:utes?)?)?\s*)?(?:easy |hard |light )?(?:run|ride|row|bike|jog|strength|mobility|cycling|rowing)\b/i.test(
      remaining,
    )
  const mixed = parts.length > 1 || extra
  // A dose can precede a family qualifier ("4x6 deload"). Limit the
  // check to the title suffix so later coaching sentences stay independent.
  const suffix = remaining.replace(/^[\s.;,|·:–—(-]+/, '').split(/\.(?=\s|$)/, 1)[0]
  const variant =
    /^(?:\d.*?\b)?(?:deload|recovery|test|hard|threshold|race|easy|tempo|heavy|light|moderate)\b/i.test(suffix)
  const identified =
    first &&
    first.length <= 120 &&
    !/\b(?:or|instead|skip|avoid|optional|maybe|either)\b/i.test(first) &&
    !/^(?:do|focus|keep|build|practice|choose|add|include)\b/i.test(first) &&
    (labelled.test(text) || parts.every((part) => named.test(recurringTitle(part, block))))
  const title = identified ? source.slice(0, source.length - stripped.length) + first : undefined
  const intensity = explicitEffort(title ? source.slice(title.length) : text, mixed)
  const detail = title
    ? source
        .slice(title.length)
        .replace(/^[\s.;,|·:–—-]+/, '')
        .replace(/^objective:\s*/i, '')
    : ''
  return {
    title,
    intensity,
    objective: detail || stripped || undefined,
    comparable: !!title && !extra && !variant,
  }
}
