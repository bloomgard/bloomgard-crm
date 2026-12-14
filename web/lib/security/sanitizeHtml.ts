/**
 * Quote documents are HTML built from a workspace's template and a quote's fields, and some of those
 * fields come from outside (a website form, a client's email read by the AI). Before a document is
 * shown, printed or turned into a PDF in the app's own page, anything that could run code is taken
 * out: scripts, frames, objects, event handlers (onerror=…), javascript: and data:text/html links,
 * <base> and refresh tags. Layout, styles, images and tables are kept.
 *
 * Browser only (it uses the browser's own inert HTML parser). On the server it returns '' rather
 * than unchecked HTML.
 */
const DROP = 'script, iframe, frame, frameset, object, embed, applet, base, noscript, template, portal, meta[http-equiv], link:not([rel~="stylesheet"])';
const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'background', 'poster', 'srcset', 'ping'];
const BAD_URL = /^\s*(javascript|vbscript|data\s*:\s*(text\/html|application\/(x-)?javascript|image\/svg))/i;
const BAD_STYLE = /expression\s*\(|javascript:|behavior\s*:|-moz-binding/i;

export function sanitizeDocumentHtml(html: string): string {
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') return '';
  const src = String(html || '');
  const doc = new DOMParser().parseFromString(src, 'text/html');
  doc.querySelectorAll(DROP).forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') { el.removeAttribute(attr.name); continue; }
      if (URL_ATTRS.includes(name) && BAD_URL.test(value.replace(/[\u0000-\u001f]/g, ''))) { el.removeAttribute(attr.name); continue; }
      if (name === 'style' && BAD_STYLE.test(value)) { el.removeAttribute(attr.name); continue; }
      // SVG animation that rewrites a link into javascript:
      if ((name === 'attributename' && /href/i.test(value)) || ((name === 'to' || name === 'values' || name === 'from') && BAD_URL.test(value))) el.removeAttribute(attr.name);
    }
  });
  doc.querySelectorAll('style').forEach((el) => { if (BAD_STYLE.test(el.textContent || '')) el.textContent = (el.textContent || '').replace(/expression\s*\(|javascript:|behavior\s*:|-moz-binding/gi, '/* removed */('); });
  const whole = /<html[\s>]|<head[\s>]|<!doctype/i.test(src);
  return whole ? `<!DOCTYPE html>${doc.documentElement.outerHTML}` : `${doc.head.innerHTML}${doc.body.innerHTML}`;
}
