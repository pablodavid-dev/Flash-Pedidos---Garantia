module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido' });

  try {
    const { loja_slug, valor, cliente_nome, prioritario, pedido_express } = req.body;
    if (!loja_slug || !valor) return res.status(400).json({ error: 'Faltam dados obrigatórios.' });

    const isExpress = !!(prioritario || pedido_express);
    const valorNumerico = parseFloat(valor);
    const valorTotalCentavos = Math.round(valorNumerico * 100);

    if (isNaN(valorTotalCentavos) || valorTotalCentavos < 800) {
      return res.status(400).json({
        error: 'O valor mínimo para pagamento via Pix Automático é de R$ 8,00. Escolha pagamento na entrega ou adicione mais itens.'
      });
    }

    const wooviAppId = process.env.WOOVI_APP_ID;
    const supabaseUrl = 'https://hgkymwpnxtjlmvziizmw.supabase.co';
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

    if (!wooviAppId) return res.status(400).json({ error: 'Chave WOOVI_APP_ID não configurada.' });
    if (!supabaseKey) throw new Error('Chave do Supabase ausente.');

    const slugLimpo = decodeURIComponent(loja_slug).toLowerCase().trim();
    const slugSemTraco = slugLimpo.replace(/[^a-z0-9]+/g, '');

    const getLojaRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=nome,slug,config_extra`, {
      headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
    });

    if (!getLojaRes.ok) throw new Error('Falha ao buscar loja no banco de dados.');
    const todasLojas = await getLojaRes.json();

    const loja = Array.isArray(todasLojas) ? todasLojas.find(l => {
      const s = (l.slug || '').toLowerCase();
      return s === slugLimpo || s.replace(/[^a-z0-9]+/g, '') === slugSemTraco;
    }) : null;

    if (!loja) return res.status(404).json({ error: 'Loja não encontrada.' });

    const pixKeyLoja = loja.config_extra?.woovi_pix_key;
    if (!pixKeyLoja) {
      return res.status(400).json({ error: 'Esta loja ainda não cadastrou a Chave Pix para recebimento automático.' });
    }

    // 1. Garante que a Subconta existe na Woovi para esta chave Pix antes de cobrar
    await fetch('https://api.woovi.com/api/v1/subaccount', {
      method: 'POST',
      headers: {
        'Authorization': wooviAppId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: loja.config_extra?.woovi_titular_nome || loja.nome || `Loja ${loja.slug}`,
        pixKey: pixKeyLoja
      })
    });

    // 2. Separa a Taxa de Serviço (R$ 0,99) e o Pedido Express (R$ 2,99) do valor base do pedido
    const taxaServicoCentavos = 99;
    const taxaPrioridadeCentavos = isExpress ? 299 : 0;
    const basePedidoCentavos = Math.max(0, valorTotalCentavos - taxaServicoCentavos - taxaPrioridadeCentavos);

    // 3. Desconta 9% redondos sobre o pedido base do lojista (Produtos + Entrega)
    const taxaPercentual = loja.config_extra?.taxa_split ? Number(loja.config_extra.taxa_split) : 9.00;
    const descontoBaseLojista = Math.round(basePedidoCentavos * (taxaPercentual / 100));

    // 4. Envia os 91% limpos para a carteira (subconta) do lojista; 9% + R$ 0,99 + Express ficam na plataforma
    const valorLiquidoLojistaCentavos = Math.max(100, basePedidoCentavos - descontoBaseLojista);
    const comissaoTotalPlataforma = valorTotalCentavos - valorLiquidoLojistaCentavos;

    const correlationID = `pedido_${slugSemTraco}_${Date.now()}`;
    const comentarioPedido = `Pedido ${loja.nome || 'Delivery'}${isExpress ? ' [EXPRESS]' : ''} - Cliente: ${cliente_nome || 'Cliente'}`;

    const payloadComSplit = {
      correlationID: correlationID,
      value: valorTotalCentavos,
      comment: comentarioPedido,
      splits: [
        {
          value: valorLiquidoLojistaCentavos,
          pixKey: pixKeyLoja,
          splitType: 'SPLIT_SUB_ACCOUNT'
        }
      ]
    };

    const wooviRes = await fetch('https://api.woovi.com/api/v1/charge', {
      method: 'POST',
      headers: {
        'Authorization': wooviAppId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payloadComSplit)
    });

    const wooviData = await wooviRes.json();

    if (!wooviRes.ok || !wooviData.charge) {
      return res.status(400).json({
        error: wooviData.error || 'Erro ao gerar Pix na Woovi',
        detalhes: wooviData
      });
    }

    const charge = wooviData.charge;
    const idRetornado = charge.correlationID || wooviData.correlationID || charge.identifier || correlationID;
    const brCode = charge.brCode || wooviData.brCode;
    const qrCodeImageUrl = charge.qrCodeImage || `https://api.woovi.com/openpix/charge/brcode/image/${idRetornado}.png`;

    return res.status(200).json({
      payment_id: idRetornado,
      status: 'pending',
      split_aplicado: true,
      comissao_prevista: (comissaoTotalPlataforma / 100).toFixed(2),
      valor_lojista: (valorLiquidoLojistaCentavos / 100).toFixed(2),
      qr_code: brCode,
      qr_code_image: qrCodeImageUrl,
      qr_code_url: qrCodeImageUrl
    });

  } catch (error) {
    console.error("Erro capturado:", error);
    return res.status(500).json({ error: 'Erro interno no servidor', detalhes: error.message });
  }
};