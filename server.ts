import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Proxy for LM Studio to handle CORS and hidden API keys
  app.all('/api/lm-proxy/*', async (req, res) => {
    const targetPath = req.params[0] || '';
    // Get target URL from header or fallback to env
    const clientTargetUrl = req.headers['x-target-base-url'] as string;
    const lmStudioBaseUrl = clientTargetUrl || process.env.VITE_LM_STUDIO_BASE_URL || 'http://localhost:1234/v1';
    
    // Prioritize the Authorization header from the client if provided, otherwise fallback to env
    const clientAuth = req.headers['authorization'];
    const apiKey = clientAuth ? clientAuth.toString().replace('Bearer ', '') : (process.env.VITE_LM_STUDIO_API_KEY || '');

    // Robust URL handling
    const cleanBaseUrl = lmStudioBaseUrl.trim().replace(/\/+$/, '');
    const cleanTargetPath = targetPath.trim().replace(/^\/+/, '');
    
    let url;
    if (cleanBaseUrl.includes('/v1')) {
      url = `${cleanBaseUrl}/${cleanTargetPath}`;
    } else {
      url = `${cleanBaseUrl}/v1/${cleanTargetPath}`;
    }

    console.log(`[Proxy] ${req.method} -> ${url}`);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000); // 20s timeout for stability

      const response = await fetch(url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'ngrok-skip-browser-warning': 'true',
          'Accept': 'application/json'
        },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      // Forward status and headers
      res.status(response.status);
      
      // Handle streaming responses
      if (req.body.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        const reader = response.body?.getReader();
        if (!reader) {
          res.end();
          return;
        }

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
        res.end();
      } else {
        const data = await response.json();
        res.json(data);
      }
    } catch (error: any) {
      console.error(`[Proxy Error] Full URL: ${url}`);
      console.error('Proxy error details:', error);
      
      let message = 'Failed to connect to LM Studio via proxy. Ensure the server is reachable.';
      if (url.includes('172.') || url.includes('192.168.') || url.includes('10.') || url.includes('localhost')) {
        message = `The cloud environment cannot connect to your local IP (${url}). Please use an ngrok URL instead.`;
      }

      res.status(500).json({ 
        error: { 
          message,
          details: error.message,
          targetUrl: url 
        } 
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

startServer();
