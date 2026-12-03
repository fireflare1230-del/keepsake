/**
 * A favorite song, shown as a simple card.
 *
 * Keepsake used to embed a YouTube player here. That loaded a third-party
 * page inside the visit, so it was removed: nothing in a visit talks to any
 * site except the AI service. A small link lets the helper sitting beside
 * them open the song in a new tab and play it on any speaker.
 */
export default function MusicEmbed({
  videoId,
  title,
  forCaretaker = false,
}: {
  videoId: string
  title: string
  /** Caretaker screens get only the link; the visit gets a small helper link. */
  forCaretaker?: boolean
}) {
  const href = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
  return (
    <figure className="rounded-xl border border-cream-deep bg-[#FFFDF9] p-6 shadow-card">
      <p className="text-2xl font-semibold text-ink">
        <span aria-hidden="true">♪ </span>
        {title}
      </p>
      <figcaption className="mt-3 text-lg text-ink-muted">
        {forCaretaker ? (
          <a className="underline" href={href} target="_blank" rel="noopener noreferrer">
            Open this song in a new tab
          </a>
        ) : (
          <>
            Your helper can play this one for you. Would you like to hum along?
            <a
              className="mt-3 block text-base text-ink-faint underline underline-offset-4"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              For the helper: play it on YouTube (opens a new tab)
            </a>
          </>
        )}
      </figcaption>
    </figure>
  )
}
