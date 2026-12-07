module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,GET,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const SAQUE_MINIMO_CENTAVOS = 1500; // R$ 15,00
  const TAXA_SAQUE_CENTAVOS = 299;    // R$ 2,99

  try {
    const wooviAppId = process.env.WOOVI_APP_ID;
    const supabaseUrl = 'https://hgkymwpnxtjlmvziizmw.supabase.co';
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

    if (!wooviAppId) return res.status(400).json({ error: 'WOOVI_APP_ID não configurado na Vercel.' });
    if (!supabaseKey) return res.status(400).json({ error: 'SUPABASE_SERVICE_KEY ausente.' });

    const body = req.method === 'POST' ? (req.body || {}) : {};
    const acao = String(body.acao || req.query?.acao || (req.method === 'GET' ? 'saldo' : 'saldo')).toLowerCase();
    const lojaSlug = body.loja_slug || req.query?.loja_slug;
    const pinInformado = body.pin !== undefined ? String(body.pin).trim() : (req.query?.pin ? String(req.query.pin).trim() : '');

    if (!lojaSlug) return res.status(400).json({ error: 'Informe a loja.' });

    const slugLimpo = decodeURIComponent(lojaSlug).toLowerCase().trim();
    const slugSemTraco = slugLimpo.replace(/[^a-z0-9]+/g, '');

    const getLojaRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=id,slug,nome,config_extra`, {
      headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
    });
    if (!getLojaRes.ok) throw new Error('Falha ao buscar loja no banco de dados.');
    const todasLojas = await getLojaRes.json();

    const loja = Array.isArray(todasLojas) ? todasLojas.find(l => {
      const s = (l.slug || '').toLowerCase();
      return s === slugLimpo || s.replace(/[^a-z0-9]+/g, '') === slugSemTraco;
    }) : null;

    if (!loja) return res.status(404).json({ error: 'Loja não encontrada.' });

    const cfg = loja.config_extra || {};
    if (cfg.pin && pinInformado && String(cfg.pin) !== pinInformado) {
      return res.status(403).json({ error: 'Acesso não autorizado (PIN inválido).' });
    }
    if (acao === 'sacar' && cfg.pin && String(cfg.pin) !== pinInformado) {
      return res.status(403).json({ error: 'Sessão inválida para saque. Faça login novamente.' });
    }

    const pixKeyLoja = cfg.woovi_pix_key;
    const historicoAtual = Array.isArray(cfg.historico_saques) ? cfg.historico_saques : [];

    if (!pixKeyLoja) {
      return res.status(200).json({
        ok: true,
        conectado: false,
        saldo_centavos: 0,
        saldo: 0,
        minimo: SAQUE_MINIMO_CENTAVOS / 100,
        taxa_saque: TAXA_SAQUE_CENTAVOS / 100,
        historico: historicoAtual
      });
    }

    // Consulta o saldo real da subconta na Woovi
    const subRes = await fetch(`https://api.woovi.com/api/v1/subaccount/${encodeURIComponent(pixKeyLoja)}`, {
      method: 'GET',
      headers: { 'Authorization': wooviAppId, 'Accept': 'application/json' },
      cache: 'no-store'
    });
    const subData = await subRes.json().catch(() => ({}));
    const subObj = subData.subAccount || subData.SubAccount || subData;
    const saldoCentavos = subRes.ok ? Math.max(0, Number(subObj?.balance || 0)) : 0;

    // AÇÃO 1: CONSULTAR SALDO + HISTÓRICO
    if (acao !== 'sacar') {
      return res.status(200).json({
        ok: true,
        conectado: true,
        pix_key: pixKeyLoja,
        saldo_centavos: saldoCentavos,
        saldo: +(saldoCentavos / 100).toFixed(2),
        minimo: SAQUE_MINIMO_CENTAVOS / 100,
        taxa_saque: TAXA_SAQUE_CENTAVOS / 100,
        historico: historicoAtual
      });
    }

    // AÇÃO 2: REALIZAR SAQUE
    const sacarTudo = !!body.sacar_tudo;
    const valorNum = parseFloat(String(body.valor || '0').replace(',', '.'));
    const valorSolicitadoCentavos = sacarTudo ? saldoCentavos : Math.round(valorNum * 100);

    if (isNaN(valorSolicitadoCentavos) || valorSolicitadoCentavos < SAQUE_MINIMO_CENTAVOS) {
      return res.status(400).json({ error: 'O valor mínimo para saque é de R$ 15,00.' });
    }
    if (valorSolicitadoCentavos > saldoCentavos) {
      return res.status(400).json({
        error: `Saldo insuficiente. Disponível na carteira: R$ ${(saldoCentavos / 100).toFixed(2).replace('.', ',')}.`
      });
    }

    const valorLiquidoCentavos = valorSolicitadoCentavos - TAXA_SAQUE_CENTAVOS;
    if (valorLiquidoCentavos < 100) {
      return res.status(400).json({ error: 'Valor líquido inválido após descontar a taxa de saque.' });
    }

    // PASSO A: Debita os R$ 2,99 da subconta de volta para a conta principal FlashPedidos
    const debitRes = await fetch(`https://api.woovi.com/api/v1/subaccount/${encodeURIComponent(pixKeyLoja)}/debit`, {
      method: 'POST',
      headers: {
        'Authorization': wooviAppId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        value: TAXA_SAQUE_CENTAVOS,
        description: `Taxa de saque FlashPedidos - ${loja.nome || loja.slug}`
      })
    });
    const debitData = await debitRes.json().catch(() => ({}));

    if (!debitRes.ok) {
      return res.status(400).json({
        error: debitData.error || 'Não foi possível processar a taxa de saque na Woovi. Verifique a permissão de débito de subconta da API.',
        detalhes: debitData
      });
    }

    // PASSO B: Transfere o valor líquido via Pix da subconta para a chave do lojista
    const idUnicoSaque = `saque_${slugSemTraco}_${Date.now()}`;
    const withdrawRes = await fetch(`https://api.woovi.com/api/v1/subaccount/${encodeURIComponent(pixKeyLoja)}/withdraw`, {
      method: 'POST',
      headers: {
        'Authorization': wooviAppId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        correlationID: idUnicoSaque,
        value: valorLiquidoCentavos
      })
    });
    const withdrawData = await withdrawRes.json().catch(() => ({}));

    if (!withdrawRes.ok) {
      return res.status(400).json({
        error: withdrawData.error || 'Erro ao enviar o Pix para a chave da loja. Tente novamente ou fale com o suporte.',
        taxa_debitada: true,
        detalhes: withdrawData
      });
    }

    const tx = withdrawData.transaction || withdrawData.withdraw || withdrawData;
    const transacaoId = tx.endToEndId || tx.endToEndID || tx.transactionID || tx.id || idUnicoSaque;
    const statusTx = tx.status || 'COMPLETED';

    const registroSaque = {
      id: idUnicoSaque,
      data: new Date().toISOString(),
      valor_solicitado: +(valorSolicitadoCentavos / 100).toFixed(2),
      taxa_saque: +(TAXA_SAQUE_CENTAVOS / 100).toFixed(2),
      valor_liquido: +(valorLiquidoCentavos / 100).toFixed(2),
      pix_key: pixKeyLoja,
      transacao_id: transacaoId,
      correlation_id: idUnicoSaque,
      status: statusTx
    };

    // Rebusca config_extra mais recente para não sobrescrever pedidos que entraram no mesmo segundo
    const freshRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=config_extra&id=eq.${loja.id}&limit=1`, {
      headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
    });
    const freshArr = await freshRes.json().catch(() => []);
    const freshCfg = (Array.isArray(freshArr) && freshArr[0]?.config_extra) ? freshArr[0].config_extra : cfg;
    const histExistente = Array.isArray(freshCfg.historico_saques) ? freshCfg.historico_saques : [];
    const novoHistorico = [...histExistente, registroSaque].slice(-100);

    await fetch(`${supabaseUrl}/rest/v1/lojas?id=eq.${loja.id}`, {
      method: 'PATCH',
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        config_extra: {
          ...freshCfg,
          historico_saques: novoHistorico
        }
      })
    });

    const novoSaldoCentavos = Math.max(0, saldoCentavos - valorSolicitadoCentavos);

    return res.status(200).json({
      ok: true,
      saque: registroSaque,
      saldo_centavos: novoSaldoCentavos,
      saldo: +(novoSaldoCentavos / 100).toFixed(2),
      historico: novoHistorico
    });
  } catch (error) {
    console.error('Erro saque-lojista:', error);
    return res.status(500).json({ error: 'Erro interno no saque: ' + error.message });
  }
};