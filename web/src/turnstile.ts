/**
 * Cloudflare Turnstile for the relay session (docs/design/web-ui.md, "RPC relay").
 * The script loads on the first read through the relay, never on page load, and
 * renders into the form's challenge slot; in managed mode it shows a checkbox only
 * when Cloudflare is unsure.
 */

/** Public by design. Cloudflare's always-pass test key in local development. */
export const TURNSTILE_SITE_KEY = import.meta.env.DEV
  ? '1x00000000000000000000AA'
  : '0x4AAAAAAG4Xt1hpTPTsC-ei';

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'error-callback': () => void;
      'refresh-expired': 'manual';
    },
  ) => string;
  reset: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let script: Promise<TurnstileApi> | null = null;
let widgetId: string | null = null;
let pending: { resolve: (token: string) => void; reject: (error: Error) => void } | null = null;

function load(): Promise<TurnstileApi> {
  script ??= new Promise<TurnstileApi>((resolve, reject) => {
    const element = document.createElement('script');
    element.src = SCRIPT_URL;
    element.async = true;
    element.onload = (): void => {
      if (window.turnstile === undefined) {
        reject(new TypeError('Failed to fetch'));
      } else {
        resolve(window.turnstile);
      }
    };
    element.onerror = (): void => {
      script = null;
      reject(new TypeError('Failed to fetch'));
    };
    document.head.append(element);
  });
  return script;
}

/** A fresh Turnstile token, solved in `container`. */
export async function turnstileToken(container: HTMLElement): Promise<string> {
  const api = await load();
  return new Promise<string>((resolve, reject) => {
    pending?.reject(new Error('Superseded'));
    pending = { resolve, reject };
    if (widgetId === null) {
      widgetId = api.render(container, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => {
          pending?.resolve(token);
          pending = null;
        },
        'error-callback': () => {
          const error = new Error('The challenge could not be solved');
          error.name = 'ChallengeError';
          pending?.reject(error);
          pending = null;
        },
        'refresh-expired': 'manual',
      });
    } else {
      api.reset(widgetId);
    }
  });
}
