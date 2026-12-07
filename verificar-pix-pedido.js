module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,GET,POST');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const payment_id = req.query?.payment_id || req.body?.charge?.correlationID || req.body?.charge?.identifier;

  if (!payment_id) {
    return res.status(200).json({ ok: true, status: 'webhook_ativo' });
  }

  try {
    const wooviAppId = process.env.WOOVI_APP_ID;
    let charge = req.body?.charge;

    if (!charge) {
      const wooviRes = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(payment_id)}`, {
        method: 'GET',
        headers: {
          'Authorization': wooviAppId,
          'Accept': 'application/json'
        },
        cache: 'no-store'
      });
      const wooviData = await wooviRes.json();
      charge = wooviData.charge;
    }

    if (!charge) {
      return res.status(200).json({ status: 'pending' });
    }

    const statusWoovi = (charge.status || '').toUpperCase();
    const isPago = statusWoovi === 'COMPLETED' || statusWoovi === 'CONFIRMED' || statusWoovi === 'PAID' || req.body?.event === 'OPENPIX:CHARGE_COMPLETED';
    const statusPadrao = isPago ? 'approved' : 'pending';

    return res.status(200).json({
      payment_id: payment_id,
      status: statusPadrao,
      woovi_status: statusWoovi,
      saldo_na_carteira: isPago
    });
  } catch (error) {
    console.error('ERRO NO VERIFICADOR:', error);
    return res.status(200).json({ status: 'error', message: error.message });
  }
};