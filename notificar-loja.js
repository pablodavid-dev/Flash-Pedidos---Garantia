module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const PUBLIC_VAPID_KEY = 'BNkR8odOFnQze4hokn7ZYSnL8MBfWFgHKHYeyx2N5E_y3FKS3dNFt0vDb6wJcL5JW-Xzr2IHRKqrQuXuR-PrgS8';
    const PRIVATE_VAPID_KEY = 'wqczexw9WH5k19xIVwDi5KY_Cbzo5qtSRW9e_XY6FJ4';

    const supabaseUrl = 'https://hgkymwpnxtjlmvziizmw.supabase.co';
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhna3ltd3BueHRqbG12emlpem13Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM4ODcxMTQsImV4cCI6MjEwOTQ2MzExNH0.bm5yKtIhX4MiDQ3RxUFm0DduXd21L8LY-ELMetHXWvE';

    const b64UrlEncode = (bytes) => {
      let bin = '';
      const arr = new Uint8Array(bytes);
      for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
      return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };

    const strToB64Url = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    const b64UrlDecodeBytes = (str) => {
      let s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const bin = atob(s);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };

    const criarHeadersVapid = async (endpoint) => {
      const urlObj = new URL(endpoint);
      const aud = `${urlObj.protocol}//${urlObj.host}`;
      const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

      const headerB64 = strToB64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
      const payloadB64 = strToB64Url(JSON.stringify({ aud, exp, sub: 'mailto:suporte@flashpedidos.online' }));
      const unsignedToken = `${headerB64}.${payloadB64}`;

      const pubBytes = b64UrlDecodeBytes(PUBLIC_VAPID_KEY);
      const x = b64UrlEncode(pubBytes.slice(1, 33));
      const y = b64UrlEncode(pubBytes.slice(33, 65));

      const cryptoKey = await globalThis.crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x, y, d: PRIVATE_VAPID_KEY, ext: true },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign']
      );

      const sigBuffer = await globalThis.crypto.subtle.sign(
        { name: 'ECDSA', hash: { name: 'SHA-256' } },
        cryptoKey,
        new TextEncoder().encode(unsignedToken)
      );

      const jwt = `${unsignedToken}.${b64UrlEncode(sigBuffer)}`;
      return {
        'Authorization': `vapid t=${jwt}, k=${PUBLIC_VAPID_KEY}`,
        'Crypto-Key': `p256ecdsa=${PUBLIC_VAPID_KEY}`,
        'TTL': '86400',
        'Urgency': 'high',
        'Content-Length': '0'
      };
    };

    const sbRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=id,nome,slug,config_extra`, {
      headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
    });
    const todasLojas = await sbRes.json();

    if (req.method === 'GET') {
      let aparelhos = 0, enviados = 0, codigos = [];
      if (Array.isArray(todasLojas)) {
        for (const l of todasLojas) {
          const subs = l.config_extra?.push_subscriptions || [];
          for (const sub of subs) {
            if (!sub || !sub.endpoint) continue;
            aparelhos++;
            try {
              const headers = await criarHeadersVapid(sub.endpoint);
              const r = await fetch(sub.endpoint, { method: 'POST', headers });
              codigos.push(r.status);
              if (r.ok || r.status === 201) enviados++;
            } catch (e) { codigos.push(e.message); }
          }
        }
      }
      return res.status(200).json({ status: 'OK', aparelhos, enviados, codigos });
    }

    const { loja_id, loja_slug } = req.body || {};
    const limpar = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const slugLimpo = limpar(loja_slug);

    const loja = Array.isArray(todasLojas) ? todasLojas.find(l => {
      if (loja_id && String(l.id) === String(loja_id)) return true;
      return slugLimpo && limpar(l.slug || l.nome) === slugLimpo;
    }) : null;

    if (!loja) return res.status(404).json({ error: 'Loja não encontrada.' });

    const listaSubs = loja.config_extra?.push_subscriptions || [];
    let enviados = 0;
    for (const sub of listaSubs) {
      if (!sub || !sub.endpoint) continue;
      try {
        const headers = await criarHeadersVapid(sub.endpoint);
        const pushRes = await fetch(sub.endpoint, { method: 'POST', headers });
        if (pushRes.ok || pushRes.status === 201) enviados++;
      } catch (_) {}
    }

    return res.status(200).json({ ok: true, enviados });
  } catch (error) {
    return res.status(200).json({ erro: error.message });
  }
};