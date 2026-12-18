import { useMemo } from 'react';
import type { ClientAnnouncement } from '../types';
import './client-announcement-content.css';

const allowedTags = new Set(['A','B','BLOCKQUOTE','BR','CODE','DEL','EM','H1','H2','H3','H4','H5','H6','HR','I','LI','OL','P','PRE','S','SPAN','STRONG','U','UL','TABLE','THEAD','TBODY','TR','TH','TD']);
const forbiddenTags = new Set(['EMBED','IFRAME','MATH','NOSCRIPT','OBJECT','SCRIPT','STYLE','SVG','TEMPLATE']);
function safeMarkup(source: string) {
  const documentValue = new DOMParser().parseFromString(source, 'text/html');
  for (const node of [...documentValue.body.querySelectorAll('*')].reverse()) {
    if (forbiddenTags.has(node.tagName)) { node.remove(); continue; }
    if (!allowedTags.has(node.tagName)) { node.replaceWith(...node.childNodes); continue; }
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase(), value = attribute.value.trim();
      const allowed = name === 'class' && /^[A-Za-z0-9 _-]{1,200}$/.test(value) ||
        name === 'title' && value.length <= 240 && !/[\u0000-\u001f]/.test(value) ||
        node.tagName === 'A' && name === 'href' && /^(?:https:\/\/|mailto:|#)/i.test(value) && !/[\u0000-\u0020"'<>]/.test(value);
      if (!allowed) node.removeAttribute(attribute.name);
      if (node.tagName === 'A' && name === 'href' && /^https:\/\//i.test(value)) node.setAttribute('rel', 'noreferrer noopener');
    }
  }
  return documentValue.body.innerHTML;
}

export default function ClientAnnouncementContent({ announcement }: { announcement: ClientAnnouncement }) {
  const markup = useMemo(() => announcement.html ? safeMarkup(announcement.body) : '', [announcement.body, announcement.html]);
  return <>
    {announcement.css?.trim() && <style>{announcement.css}</style>}
    {announcement.html
      ? <div id="client-announcement-content" className="client-modal-body client-announcement-content" dangerouslySetInnerHTML={{ __html: markup }}/>
      : <div id="client-announcement-content" className="client-modal-body">{announcement.body}</div>}
  </>;
}
