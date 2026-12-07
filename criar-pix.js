module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const { storeName, valor } = req.body || {};
    const wooviAppId = process.env.WOOVI_APP_ID;
    const mpToken = process.env.MP_ACCESS_TOKEN || process.env.MERCADOPAGO_ACCESS_TOKEN || process.env.MERCADO_PAGO_ACCESS_TOKEN || process.env.ACCESS_TOKEN;

    // Busca o valor configurado no Admin (flash_config_global) ou usa R$ 49,00 padrão
    let valorNum = valor ? parseFloat(valor) : 49.00;
    if (!valor) {
      try {
        const supabaseUrl = 'https://hgkymwpnxtjlmvziizmw.supabase.co';
        const supabaseKey = process.env.SUPABASE_SERVICE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhna3ltd3BueHRqbG12emlpem13Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM4ODcxMTQsImV4cCI6MjEwOTQ2MzExNH0.bm5yKtIhX4MiDQ3RxUFm0DduXd21L8LY-ELMetHXWvE';
        const cfgRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=valor_assinatura&slug=eq.flash_config_global&limit=1`, {
          headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
        });
        const cfgData = await cfgRes.json();
        if (Array.isArray(cfgData) && cfgData[0]?.valor_assinatura !== undefined && cfgData[0]?.valor_assinatura !== null) {
          const valDb = parseFloat(cfgData[0].valor_assinatura);
          if (!isNaN(valDb) && valDb > 0) valorNum = valDb;
        }
      } catch (_) {}
    }

    // 1. PRIORIDADE: Gera pela Woovi (aparece nome oficial do FlashPedidos/CNPJ no banco)
    if (wooviAppId) {
      const correlationID = `assinatura_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const wooviRes = await fetch('https://api.woovi.com/api/v1/charge', {
        method: 'POST',
        headers: {
          'Authorization': wooviAppId,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          correlationID: correlationID,
          value: Math.round(valorNum * 100),
          comment: `Assinatura FlashPedidos Pro - ${storeName || 'Loja'}`
        })
      });

      const wooviData = await wooviRes.json();
      const charge = wooviData.charge;
      if (wooviRes.ok && charge) {
        const idFinal = charge.correlationID || charge.identifier || correlationID;
        const brCode = charge.brCode || wooviData.brCode;
        const qrImg = charge.qrCodeImage || `https://api.woovi.com/openpix/charge/brcode/image/${idFinal}.png`;
        return res.status(200).json({
          id: idFinal,
          payment_id: idFinal,
          gateway: 'woovi',
          status: 'pending',
          qr_code: brCode,
          qr_code_base64: qrImg,
          qr_code_image: qrImg
        });
      }
    }

    // 2. FALLBACK: Mercado Pago caso a Woovi não esteja configurada
    if (mpToken) {
      const mpRes = await fetch('https://api.mercadopago.com/v1/payments', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${mpToken}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': `ass_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        },
        body: JSON.stringify({
          transaction_amount: valorNum,
          description: `Assinatura FlashPedidos Pro - ${storeName || 'Loja'}`,
          payment_method_id: 'pix',
          payer: { email: 'cliente@flashpedidos.online' }
        })
      });

      const mpData = await mpRes.json();
      const tx = mpData?.point_of_interaction?.transaction_data;

      if (mpRes.ok && mpData.id && tx?.qr_code) {
        return res.status(200).json({
          id: String(mpData.id),
          payment_id: String(mpData.id),
          gateway: 'mercadopago',
          status: 'pending',
          qr_code: tx.qr_code,
          qr_code_base64: tx.qr_code_base64,
          qr_code_image: tx.qr_code_base64 ? `data:image/png;base64,${tx.qr_code_base64}` : ''
        });
      }
    }

    return res.status(400).json({ error: 'Nenhuma chave de pagamento válida encontrada na Vercel.' });
  } catch (error) {
    console.error('Erro criar-pix:', error);
    return res.status(500).json({ error: 'Erro ao gerar Pix', detalhes: error.message });
  }
};