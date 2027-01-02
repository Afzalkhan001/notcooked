// Web addresses in commands and settings: which stay on this computer or in a private network, and which are only a number.

export interface Address {
  url: string;
  /** Without encryption. */
  open: boolean;
  /** Without port, and without a name and password before it. */
  host: string;
  /** As it is really asked for: `https://a.example@b.example/x` goes to b.example. */
  goesTo: string;
}

const URL_IN_TEXT = /\b(https?):\/\/(?:[^\s/@"'`]*@)?(\[[\da-f:.]+\]|[^\s/:?#"'`<>()|;,\\]+)(?::\d+)?([^\s"'`<>()|;,]*)/gi;

export const addresses = (text: string): Address[] =>
  [...text.matchAll(URL_IN_TEXT)].map((m) => {
    const host = m[2]!.toLowerCase();
    return { url: m[0], open: /^http$/i.test(m[1]!), host, goesTo: `${m[1]!.toLowerCase()}://${host}${m[3] || '/'}` };
  });

const PRIVATE_NUMBER = /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^\[(?:::1?|f[cde][\da-f]{2}:.*)\]$/;
/** Names that only work inside a company, a cluster or a home. A name without a dot is a container or a computer nearby. */
const PRIVATE_NAME = /^[^.[]+$|\.(?:localhost|local|internal|intranet|lan|home|corp|test|svc|home\.arpa|ts\.net)$/;

/** `3405803785` and `0xcb007109` are numbers of computers too. */
export const isNumber = (host: string): boolean => /^(?:\d{1,3}\.){3}\d{1,3}$|^\[|^(?:0x[\da-f]+|\d+)$/.test(host);
/** A variable stands there, so nobody can tell. */
export const isOpenEnded = (host: string): boolean => /[$%{}*]/.test(host);
/** On this computer or in a private network. */
export const isNear = (host: string): boolean => PRIVATE_NUMBER.test(host) || (PRIVATE_NAME.test(host) && !isNumber(host) && !isOpenEnded(host));
/** Anyone on the way can read and change what is sent, or nobody can tell whose computer it is. */
export const isShady = (a: Address): boolean => !isNear(a.host) && !isOpenEnded(a.host) && (a.open || isNumber(a.host));
