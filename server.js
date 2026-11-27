import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const distDir = path.join(__dirname, 'dist');

app.use(express.static(distDir, { extensions: ['html'] }));

app.get(['/', '/index.html'], (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

app.get(['/admin', '/admin/', '/admin.html'], (_req, res) => {
  res.sendFile(path.join(distDir, 'admin.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
