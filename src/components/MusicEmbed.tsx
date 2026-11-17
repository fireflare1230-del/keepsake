/**
 * A favorite song, shown as a simple card.
 *
 * Keepsake used to embed a YouTube player here. That loaded a third-party
 * page inside the visit, so it was removed: nothing in a visit talks to any
 * site except the AI service. The caretaker can still open the song in a new
 * tab from the profile editor and play it on any speaker.
 */
export default function MusicEmbed({
  videoId,
  title,
  forCaretaker = false,
}: {
  videoId: string
  title: string
  /** Caretaker screens get a link out; the person's screen never does. */
  forCaretaker?: boolean
}) {
  return (
    <figure className="rounded-xl border border-cream-deep bg-[#FFFDF9] p-6 shadow-card">
      <p className="text-2xl font-semibold text-ink">
        <span aria-hidden="true">♪ </span>
        {title}
      </p>
      <figcaption className="mt-3 text-lg text-ink-muted">
        {forCaretaker ? (
          <a
            className="underline"
            href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open this song in a new tab
          </a>
        ) : (
          'Your helper can play this one for you. Would you like to hum along?'
        )}
      </figcaption>
    </figure>
  )
}
