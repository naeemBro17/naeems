/** Fix 181: the message exactly as a phone shows it. */
export function PhonePreview({ title, body }: { title: string; body: string }) {
  return (
    <div className="n181-phone" data-testid="push-preview">
      <img loading="lazy" src="/icons/icon-192.png" alt="" width={40} height={40} />
      <div>
        <small>
          NAEEM&apos;S <span>now</span>
        </small>
        <b>{title.trim() === '' ? 'Your title' : title}</b>
        <p>{body.trim() === '' ? 'Your message' : body}</p>
      </div>
    </div>
  );
}
