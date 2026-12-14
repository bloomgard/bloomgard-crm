/**
 * Which files may be uploaded, attached or kept. Sizes are limited where uploads are prepared
 * (lib/mail/store.ts MAX_FILE, and the storage bucket itself). Here: programs are refused by name
 * everywhere, scripts and macro documents also in mail to clients (the last extension counts, so
 * "invoice.pdf.exe" is a program), and programs by content when a file
 * is read back (a renamed program still starts with its program header). SVG images are allowed
 * unless they carry script.
 */

/** Programs and installers: refused everywhere. */
export const PROGRAM_EXTENSIONS = new Set([
  'exe', 'dll', 'com', 'bat', 'cmd', 'msi', 'msp', 'mst', 'scr', 'pif', 'cpl', 'sys', 'drv', 'ocx',
  'jar', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'wsc', 'ps1', 'psm1', 'psd1', 'ps1xml', 'command',
  'app', 'apk', 'ipa', 'dmg', 'pkg', 'deb', 'rpm', 'lnk', 'reg', 'inf', 'hta',
  'gadget', 'application', 'msc', 'scf', 'url', 'website', 'appref-ms', 'settingcontent-ms', 'library-ms', 'iqy', 'slk',
]);
/** Scripts, web pages and macro documents: also refused in email sent to clients (strict). Company data may hold them. */
export const SCRIPT_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'html', 'htm', 'xhtml', 'mht', 'mhtml', 'shtml',
  'php', 'phtml', 'asp', 'aspx', 'jsp', 'cgi', 'pl', 'py',
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppam', 'ppsm', 'sldm',
]);

export const extensionOf = (name: string) => {
  const n = String(name || '').trim().toLowerCase().replace(/[\s.]+$/, '');
  const i = n.lastIndexOf('.');
  return i > 0 ? n.slice(i + 1) : '';
};

/** Null when the name is acceptable, else why not. `strict` (mail to clients) also refuses scripts and macro documents. */
export function blockedName(name: string, o: { strict?: boolean } = {}): string | null {
  const n = String(name || '');
  if (!n.trim()) return 'The file needs a name.';
  if (/[\u0000-\u001f\u202e\u202d]/.test(n)) return `"${n.replace(/[\u0000-\u001f\u202e\u202d]/g, '?')}" has hidden characters in its name.`;
  const ext = extensionOf(n);
  if (PROGRAM_EXTENSIONS.has(ext) || (o.strict && SCRIPT_EXTENSIONS.has(ext))) return `${n.slice(0, 120)} is a program or script (.${ext}), which cannot be uploaded or sent. Zip it, or send a PDF or document instead.`;
  return null;
}

export function assertAllowedName(name: string, o: { strict?: boolean } = {}) {
  const why = blockedName(name, o);
  if (why) throw new Error(why);
}

/** Null when the bytes look harmless, else what they are. Looks only at the start of the file. */
export function dangerousContent(buf: Uint8Array | Buffer, name = ''): string | null {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const at = (i: number) => b[i];
  if (b.length >= 2 && at(0) === 0x4d && at(1) === 0x5a) return 'a Windows program';                                  // MZ
  if (b.length >= 4 && at(0) === 0x7f && at(1) === 0x45 && at(2) === 0x4c && at(3) === 0x46) return 'a Linux program'; // ELF
  if (b.length >= 4) {
    const m = ((at(0) << 24) | (at(1) << 16) | (at(2) << 8) | at(3)) >>> 0;
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(m) && !/\.class$/i.test(name)) return 'a Mac program';
  }
  if (b.length >= 2 && at(0) === 0x23 && at(1) === 0x21) return 'a script';                                            // #!
  const head = Buffer.from(b.subarray(0, 4096)).toString('utf8').toLowerCase();
  const ext = extensionOf(name);
  if (ext === 'svg' && /<script|\son\w+\s*=|javascript:/.test(head)) return 'an image with script in it';
  if (!['html', 'htm', 'svg', 'xml', 'txt', 'md', 'csv', 'json', 'eml'].includes(ext) && /^\s*(<!doctype html|<html|<script)/.test(head)) return 'a web page';
  return null;
}
