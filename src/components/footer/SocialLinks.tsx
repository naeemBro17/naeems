import { siFacebook, siYoutube, siWhatsapp, siInstagram, siThreads } from 'simple-icons';

export interface SocialLinksProps {
  facebook?: string | null;
  group?: string | null;
  youtube?: string | null;
  whatsapp?: string | null;
  instagram?: string | null;
  threads?: string | null;
}

interface SocialItem {
  key: string;
  name: string;
  href: string;
  icon: JSX.Element;
}

function BrandIcon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" focusable="false">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

function GroupIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

export default function SocialLinks(props: SocialLinksProps) {
  const all: Array<SocialItem | null> = [
    props.facebook ? { key: 'facebook', name: 'Facebook', href: props.facebook, icon: <BrandIcon path={siFacebook.path} /> } : null,
    props.group ? { key: 'group', name: 'Group', href: props.group, icon: <GroupIcon /> } : null,
    props.youtube ? { key: 'youtube', name: 'YouTube', href: props.youtube, icon: <BrandIcon path={siYoutube.path} /> } : null,
    props.whatsapp ? { key: 'whatsapp', name: 'WhatsApp', href: props.whatsapp, icon: <BrandIcon path={siWhatsapp.path} /> } : null,
    props.instagram ? { key: 'instagram', name: 'Instagram', href: props.instagram, icon: <BrandIcon path={siInstagram.path} /> } : null,
    props.threads ? { key: 'threads', name: 'Threads', href: props.threads, icon: <BrandIcon path={siThreads.path} /> } : null,
  ];
  const items = all.filter((x): x is SocialItem => x !== null);
  if (items.length === 0) return null;

  return (
    <section className="f91-social" aria-label="Follow NAEEM'S">
      <p className="f91-social__cap">FOLLOW US</p>
      <ul className="f91-social__grid">
        {items.map((it) => (
          <li key={it.key}>
            <a
              className="f91-social__item"
              href={it.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`NAEEM'S on ${it.name}`}
            >
              <span className="f91-social__circle">{it.icon}</span>
              <span className="f91-social__name">{it.name}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
