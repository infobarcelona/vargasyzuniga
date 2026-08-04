const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

/**
 * Se conecta a la bandeja por IMAP, revisa los correos recientes,
 * y devuelve solo los que: (a) no han sido procesados antes (segun
 * su Message-ID, contra la coleccion de Mongo) y (b) son relevantes
 * segun el filtro que se le pase.
 *
 * @param {(messageId: string) => Promise<boolean>} yaProcesado
 * @param {number} diasHaciaAtras cuantos dias atras revisar (ventana de busqueda)
 */
async function leerDesdeUnaCuenta({ user, pass, host, port, yaProcesado, diasHaciaAtras }) {
  const client = new ImapFlow({
    host: host || 'mail.vargasyzuniga.cl',
    port: parseInt(port || '993'),
    secure: true,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 30000,
    greetingTimeout: 30000,
    socketTimeout: 60000,
    tls: { rejectUnauthorized: false }
  });
  client.on('error', (err) => {
    console.error(`[PJUD] ImapFlow error para ${user}: ${err.message}`);
  });

  const resultados = [];

  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const desde = new Date();
      desde.setDate(desde.getDate() - diasHaciaAtras);

      // Buscamos correos del PJUD dentro de la ventana de dias.
      const uids = await client.search({
        since: desde,
        from: '@pjud.cl'
      });
      console.log('[PJUD] Correos encontrados en Gmail:', uids.length);

      for (const uid of uids) {
        const { source } = await client.fetchOne(uid, { source: true });
        const parsed = await simpleParser(source);

        const messageId = parsed.messageId || `${uid}-${parsed.date?.toISOString()}`;
        console.log('[PJUD] Correo:', parsed.from?.text, '|', parsed.subject);
        if (await yaProcesado(messageId)) continue;

        resultados.push({
          messageId,
          from: parsed.from?.text || '',
          subject: parsed.subject || '',
          textBody: parsed.text || '',
          htmlBody: parsed.html || '',
          date: parsed.date || new Date(),
          attachments: (parsed.attachments || []).filter((a) =>
            /\.xlsx?$/i.test(a.filename || '')
          )
        });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }

  return resultados;
}

async function leerCorreosNuevos({ yaProcesado, diasHaciaAtras = 7 }) {
  const host = process.env.IMAP_HOST || 'mail.vargasyzuniga.cl';
  const port = process.env.IMAP_PORT || '993';

  // Cuenta principal
  const cuentas = [
    { user: process.env.IMAP_USER, pass: process.env.IMAP_PASS },
  ];

  // Cuentas adicionales (IMAP_USER_2, IMAP_PASS_2, etc.)
  for (let i = 2; i <= 10; i++) {
    const user = process.env[`IMAP_USER_${i}`];
    const pass = process.env[`IMAP_PASS_${i}`];
    if (user && pass) cuentas.push({ user, pass });
  }

  const todosLosResultados = [];
  for (const cuenta of cuentas) {
    if (!cuenta.user || !cuenta.pass) continue;
    try {
      console.log(`[PJUD] Leyendo correos de: ${cuenta.user}`);
      const timeout = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Timeout 45s')), 45000)
      );
      const resultados = await Promise.race([
        leerDesdeUnaCuenta({ ...cuenta, host, port, yaProcesado, diasHaciaAtras }),
        timeout
      ]);
      todosLosResultados.push(...resultados);
    } catch (err) {
      console.error(`[PJUD] Error leyendo ${cuenta.user}: ${err.message}`);
    }
  }
  return todosLosResultados;
}

module.exports = { leerCorreosNuevos };
