module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido' });

  try {
    const {
      loja_slug,
      pix_key,
      pix_type,
      titular_nome,
      titular_cpf,
      pedido_express_ativo
    } = req.body || {};

    if (!loja_slug || !pix_key) {
      return res.status(400).json({ error: 'Informe a chave Pix da loja.' });
    }

    const titularLimpo = String(titular_nome || '').trim();
    if (titular_nome !== undefined && titularLimpo.split(/\s+/).filter(Boolean).length < 2) {
      return res.status(400).json({ error: 'Informe o Nome Completo (nome e sobrenome) do responsável.' });
    }

    const cpfLimpo = String(titular_cpf || '').replace(/\D/g, '');
    if (titular_cpf !== undefined && cpfLimpo.length !== 11) {
      return res.status(400).json({ error: 'Informe um CPF válido com 11 dígitos.' });
    }

    const wooviAppId = process.env.WOOVI_APP_ID;
    const supabaseUrl = 'https://hgkymwpnxtjlmvziizmw.supabase.co';
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

    if (!wooviAppId) return res.status(400).json({ error: 'WOOVI_APP_ID não configurado na Vercel.' });
    if (!supabaseKey) return res.status(400).json({ error: 'SUPABASE_SERVICE_KEY ausente.' });

    const slugLimpo = decodeURIComponent(loja_slug).toLowerCase().trim();
    const slugSemTraco = slugLimpo.replace(/[^a-z0-9]+/g, '');

    const getLojaRes = await fetch(`${supabaseUrl}/rest/v1/lojas?select=id,slug,nome,config_extra`, {
      headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` }
    });
    const todasLojas = await getLojaRes.json();

    const loja = Array.isArray(todasLojas) ? todasLojas.find(l => {
      const s = (l.slug || '').toLowerCase();
      return s === slugLimpo || s.replace(/[^a-z0-9]+/g, '') === slugSemTraco;
    }) : null;

    if (!loja) return res.status(404).json({ error: 'Loja não encontrada no banco.' });

    let chaveLimpa = String(pix_key).trim();
    if (!chaveLimpa.includes('@') && chaveLimpa.length < 30) {
      chaveLimpa = chaveLimpa.replace(/[^\d+]/g, '');
    }
    if (!chaveLimpa) {
      return res.status(400).json({ error: 'Informe uma chave Pix válida.' });
    }

    // Cria/garante a Subconta na Woovi para a chave Pix do lojista
    await fetch('https://api.woovi.com/api/v1/subaccount', {
      method: 'POST',
      headers: {
        'Authorization': wooviAppId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: titularLimpo || loja.nome || `Loja ${loja.slug}`,
        pixKey: chaveLimpa
      })
    });

    const expressAtivo = pedido_express_ativo !== false;
    const configAtual = loja.config_extra || {};

    const novoConfig = {
      ...configAtual,
      mp_conectado: true,
      woovi_conectado: true,
      woovi_subaccount_ativa: true,
      woovi_pix_key: chaveLimpa,
      woovi_pix_type: pix_type || 'PIX',
      woovi_titular_nome: titularLimpo || configAtual.woovi_titular_nome || '',
      woovi_titular_cpf: cpfLimpo || configAtual.woovi_titular_cpf || '',
      flash_parceiros_ativo: true,
      pedido_express_ativo: expressAtivo,
      pedido_prioritario_ativo: expressAtivo
    };

    await fetch(`${supabaseUrl}/rest/v1/lojas?id=eq.${loja.id}`, {
      method: 'PATCH',
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ config_extra: novoConfig })
    });

    return res.status(200).json({
      ok: true,
      pixKey: chaveLimpa,
      subconta_criada: true,
      flash_parceiros_ativo: true,
      pedido_express_ativo: expressAtivo
    });
  } catch (error) {
    console.error('Erro:', error);
    return res.status(500).json({ error: 'Erro interno: ' + error.message });
  }
};