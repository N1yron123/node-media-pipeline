'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('fs/promises');
const path = require('path');
const { detectImageFormat } = require('./utils/magicBytes');
const { processImage, UPLOADS_DIR } = require('./services/mediaService');

const app = express();
const PORT = process.env.PORT || 3001;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MANIFEST_PATH = path.join(UPLOADS_DIR, 'manifest.json');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});

async function readManifest() {
  try {
    const records = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
    return Array.isArray(records) ? records : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeManifest(records) {
  const temporary = MANIFEST_PATH + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(records, null, 2));
  await fs.rename(temporary, MANIFEST_PATH);
}

app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOADS_DIR));

app.post('/api/images', upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Выберите изображение для загрузки' });
    }

    const format = detectImageFormat(req.file.buffer);
    if (!format) {
      return res.status(400).json({
        error: 'Файл не является допустимым изображением JPEG, PNG или WebP'
      });
    }

    const record = await processImage(req.file.buffer, {
      sourceFormat: format,
      watermarkText: req.body.watermark || '',
      quality: req.body.quality
    });

    const manifest = await readManifest();
    manifest.unshift(record);
    await writeManifest(manifest);
    return res.status(201).json(record);
  } catch (error) {
    next(error);
  }
});

app.get('/api/images', async (req, res, next) => {
  try {
    const records = await readManifest();
    records.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(records);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/images/:id', async (req, res, next) => {
  try {
    const records = await readManifest();
    const index = records.findIndex((record) => record.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: 'Изображение не найдено' });

    const [record] = records.splice(index, 1);
    await Promise.all([
      fs.rm(path.join(UPLOADS_DIR, record.id + '-thumb.webp'), { force: true }),
      fs.rm(path.join(UPLOADS_DIR, record.id + '-full.webp'), { force: true })
    ]);
    await writeManifest(records);
    res.json({ message: 'Изображение удалено', id: record.id });
  } catch (error) {
    next(error);
  }
});

// Multer errors occur before the route handler and are handled by this middleware.
app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Файл превышает лимит 5 МБ' });
    }
    return res.status(400).json({ error: 'Ошибка загрузки: ' + error.code });
  }

  console.error(error);
  const status = error.status || 500;
  res.status(status).json({
    error: status === 500 ? 'Внутренняя ошибка сервера' : error.message
  });
});

async function start() {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  try {
    await fs.access(MANIFEST_PATH);
  } catch {
    await fs.writeFile(MANIFEST_PATH, '[]\n');
  }

  app.listen(PORT, () => {
    console.log('Media pipeline запущен: http://localhost:' + PORT);
  });
}

start().catch((error) => {
  console.error('Не удалось запустить сервер:', error);
  process.exitCode = 1;
});
