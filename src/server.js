const app = require('./app');
const config = require('./config/env');
const prisma = require('./config/database');
const redis = require('./config/redis'); 
const cron = require('node-cron');
const expirarCuponsJob = require('./jobs/expirarCupons');
const aniversariosJob = require('./jobs/aniversariosJob');
const clienteSumidoJob  = require('./jobs/clienteSumidoJob');
const alertasAdocaoJob  = require('./jobs/alertasAdocaoJob');
const vetLembretesJob   = require('./jobs/vetLembretesJob');

const startServer = async () => {
  await prisma.$connect();
  console.log('✅ Banco de dados conectado');

  await redis.ping(); // <- valida conexão na inicialização
  console.log('✅ Redis conectado');
  
  cron.schedule('*/15 * * * *', expirarCuponsJob);
  console.log('✅ Job de expiração de cupons agendado');

  // Todo dia às 8h — notifica tutores com pets aniversariantes
  cron.schedule('0 8 * * *', aniversariosJob, { timezone: 'America/Sao_Paulo' });
  console.log('✅ Job de aniversários agendado (diário às 8h)');

  // Todo dia às 9h — notifica clientes que sumiram há 30 dias
  cron.schedule('0 9 * * *', clienteSumidoJob, { timezone: 'America/Sao_Paulo' });
  console.log('✅ Job de cliente sumido agendado (diário às 9h)');

  // A cada 30 min — avisa quem criou um alerta de adoção quando chega um animal compatível
  cron.schedule('*/30 * * * *', alertasAdocaoJob);
  console.log('✅ Job de alertas de adoção agendado (a cada 30 min)');

  // A cada 15 min — lembretes de consulta e de reforço de vacina (portal do vet) + limpeza de códigos de vínculo vencidos
  cron.schedule('*/15 * * * *', vetLembretesJob);
  console.log('✅ Job de lembretes do vet agendado (a cada 15 min)');

  const server = app.listen(config.port, () => {
    console.log(`🚀 Server running on port ${config.port} [${config.nodeEnv}]`);
  });

  process.on('unhandledRejection', (err) => {
    console.error('UNHANDLED REJECTION 💥', err.name, err.message);
    server.close(() => process.exit(1));
  });

  process.on('SIGTERM', async () => {
    console.log('👋 SIGTERM — graceful shutdown');
    await prisma.$disconnect();
    server.close(() => process.exit(0));
  });

  process.on('SIGINT', async () => {
    console.log('👋 SIGINT — graceful shutdown');
    await prisma.$disconnect();
    server.close(() => process.exit(0));
  });
};

startServer().catch((err) => {
  console.error('❌ Falha ao iniciar servidor:', err);
  process.exit(1);
});
