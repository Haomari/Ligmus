const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

function splitSetCookieHeader(cookiesString) {
  if (!cookiesString) return [];
  const cookiesStrings = [];
  let pos = 0;
  let start;
  let ch;
  let lastComma;
  let nextStart;
  let cookiesSeparatorFound;

  function skipWhitespace() {
    while (pos < cookiesString.length && /\s/.test(cookiesString.charAt(pos))) {
      pos += 1;
    }
    return pos < cookiesString.length;
  }

  function notSpecialChar() {
    ch = cookiesString.charAt(pos);
    return ch !== '=' && ch !== ';' && ch !== ',';
  }

  while (pos < cookiesString.length) {
    start = pos;
    cookiesSeparatorFound = false;

    while (skipWhitespace()) {
      ch = cookiesString.charAt(pos);
      if (ch === ',') {
        lastComma = pos;
        pos += 1;
        skipWhitespace();
        nextStart = pos;
        while (pos < cookiesString.length && notSpecialChar()) {
          pos += 1;
        }
        if (pos < cookiesString.length && cookiesString.charAt(pos) === '=') {
          cookiesSeparatorFound = true;
          pos = nextStart;
          cookiesStrings.push(cookiesString.substring(start, lastComma));
          start = pos;
        } else {
          pos = lastComma + 1;
        }
      } else {
        pos += 1;
      }
    }

    if (!cookiesSeparatorFound || pos >= cookiesString.length) {
      cookiesStrings.push(cookiesString.substring(start, cookiesString.length));
    }
  }

  return cookiesStrings.map((c) => c.trim()).filter(Boolean);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

config.server = config.server || {};
const previousEnhanceMiddleware = config.server.enhanceMiddleware;

config.server.enhanceMiddleware = (middleware, metroServer) => {
  const baseMiddleware = previousEnhanceMiddleware
    ? previousEnhanceMiddleware(middleware, metroServer)
    : middleware;

  return async (req, res, next) => {
    if (!req.url || (req.url !== '/api/proxy' && !req.url.startsWith('/api/proxy?'))) {
      return baseMiddleware(req, res, next);
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Requested-With, x-baner, requestkey, X-Librus-Cookie, X-Librus-Referer, X-Librus-Origin, X-Librus-User-Agent, Accept'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Librus-Set-Cookie, X-Final-Url, Content-Type, Location'
    );

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const parsedReqUrl = new URL(req.url, 'http://localhost');
      const targetUrl = parsedReqUrl.searchParams.get('url');
      if (!targetUrl) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Missing url query parameter' }));
        return;
      }

      const cookieJar = new Map();
      const incomingCookieHeader = req.headers['x-librus-cookie'];
      if (typeof incomingCookieHeader === 'string' && incomingCookieHeader.trim()) {
        for (const pair of incomingCookieHeader.split(';')) {
          const eqIdx = pair.indexOf('=');
          if (eqIdx > 0) {
            const name = pair.slice(0, eqIdx).trim();
            const val = pair.slice(eqIdx + 1).trim();
            if (name) {
              cookieJar.set(name, val);
            }
          }
        }
      }

      const rawBody =
        req.method && req.method !== 'GET' && req.method !== 'HEAD'
          ? await readRequestBody(req)
          : null;

      const accumulatedCookies = [];
      let currentUrl = targetUrl;
      let currentMethod = req.method || 'GET';
      let currentBody = rawBody && rawBody.length > 0 ? rawBody : undefined;
      let currentReferer = req.headers['x-librus-referer'] || undefined;
      let finalRes = null;

      for (let hop = 0; hop < 10; hop += 1) {
        const hopHeaders = {
          'User-Agent':
            req.headers['x-librus-user-agent'] ||
            req.headers['user-agent'] ||
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
          Accept: req.headers['accept'] || '*/*',
        };

        if (currentReferer) {
          hopHeaders['Referer'] = String(currentReferer);
        }

        if (currentBody && req.headers['content-type']) {
          hopHeaders['Content-Type'] = String(req.headers['content-type']);
        }

        if (hop === 0) {
          if (req.headers['x-librus-origin']) {
            hopHeaders['Origin'] = String(req.headers['x-librus-origin']);
          }
          if (req.headers['x-requested-with']) {
            hopHeaders['X-Requested-With'] = String(req.headers['x-requested-with']);
          }
          if (req.headers['x-baner']) {
            hopHeaders['x-baner'] = String(req.headers['x-baner']);
          }
          if (req.headers['requestkey']) {
            hopHeaders['requestkey'] = String(req.headers['requestkey']);
          }
        }

        if (cookieJar.size > 0) {
          const cookieParts = [];
          for (const [k, v] of cookieJar.entries()) {
            cookieParts.push(`${k}=${v}`);
          }
          hopHeaders['Cookie'] = cookieParts.join('; ');
        }

        const upstreamRes = await fetch(currentUrl, {
          method: currentMethod,
          headers: hopHeaders,
          body: currentBody,
          redirect: 'manual',
        });

        let hopSetCookies = [];
        if (typeof upstreamRes.headers.getSetCookie === 'function') {
          hopSetCookies = upstreamRes.headers.getSetCookie();
        } else if (upstreamRes.headers.get('set-cookie')) {
          hopSetCookies = splitSetCookieHeader(upstreamRes.headers.get('set-cookie'));
        }

        for (const rawCookie of hopSetCookies) {
          accumulatedCookies.push(rawCookie);
          const firstPart = rawCookie.split(';')[0] || '';
          const eqIdx = firstPart.indexOf('=');
          if (eqIdx > 0) {
            const name = firstPart.slice(0, eqIdx).trim();
            const value = firstPart.slice(eqIdx + 1).trim();
            if (name) {
              cookieJar.set(name, value);
            }
          }
        }

        const location = upstreamRes.headers.get('location');
        const isRedirect =
          upstreamRes.status >= 300 && upstreamRes.status < 400 && Boolean(location);

        if (isRedirect && location && hop < 9) {
          currentReferer = currentUrl;
          currentUrl = new URL(location, currentUrl).toString();
          if (
            upstreamRes.status === 301 ||
            upstreamRes.status === 302 ||
            upstreamRes.status === 303
          ) {
            currentMethod = 'GET';
            currentBody = undefined;
          }
          continue;
        }

        finalRes = upstreamRes;
        break;
      }

      if (!finalRes) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Proxy redirect limit exceeded' }));
        return;
      }

      const arrayBuffer = await finalRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      finalRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (
          lower === 'content-encoding' ||
          lower === 'content-length' ||
          lower === 'transfer-encoding' ||
          lower === 'set-cookie' ||
          lower.startsWith('access-control-')
        ) {
          return;
        }
        res.setHeader(key, value);
      });

      res.setHeader('X-Librus-Set-Cookie', JSON.stringify(accumulatedCookies));
      res.setHeader('X-Final-Url', currentUrl);
      res.statusCode = finalRes.status;
      res.end(buffer);
    } catch (err) {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: err && err.message ? err.message : 'Upstream proxy request failed',
        })
      );
    }
  };
};

module.exports = config;
