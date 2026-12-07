module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,GET,POST');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const id = req.query?.id || req.query?.payment_id || req.body?.charge?.correlationID;
  if (!id) return res.status(200).json({ status: 'pending' });

  try {
    const wooviAppId = process.env.WOOVI_APP_ID;
    const mpToken = process.env.MP_ACCESS_TOKEN || process.env.MERCADOPAGO_ACCESS_TOKEN || process.env.MERCADO_PAGO_ACCESS_TOKEN || process.env.ACCESS_TOKEN;

    // 1. Consulta na Woovi (padrão atual)
    if (wooviAppId && !/^\d+$/.test(String(id))) {
      const wooviRes = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(id)}`, {
        method: 'GET',
        headers: {
          'Authorization': wooviAppId,
          'Accept': 'application/json'
        },
        cache: 'no-store'
      });

      const wooviData = await wooviRes.json();
      const charge = wooviData?.charge;
      if (wooviRes.ok && charge) {
        const st = (charge.status || '').toUpperCase();
        const isPago = st === 'COMPLETED' || st === 'CONFIRMED' || st === 'PAID';
        return res.status(200).json({
          id: String(id),
          payment_id: String(id),
          status: isPago ? 'approved' : 'pending',
          woovi_status: st
        });
      }
    }

    // 2. Fallback: Mercado Pago (caso o ID seja numérico)
    if (mpToken) {
      const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(id)}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${mpToken}`,
          'Accept': 'application/json'
        },
        cache: 'no-store'
      });

      const mpData = await mpRes.json();
      if (mpRes.ok) {
        const statusMp = (mpData.status || '').toLowerCase();
        return res.status(200).json({
          id: String(id),
          payment_id: String(id),
          status: statusMp === 'approved' ? 'approved' : 'pending',
          mp_status: statusMp
        });
      }
    }

    return res.status(200).json({ status: 'pending' });
  } catch (error) {
    return res.status(200).json({ status: 'pending' });
  }
};