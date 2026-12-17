const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const env = require('./config/env');
const routes = require('./routes');
const { UPLOAD_DIR } = require('./middleware/upload');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const createApp = () => {
	const app = express();
	app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
	app.use(cors({ origin: env.clientOrigins, credentials: true }));
	app.use(express.json({ limit: '100kb' }));
	// Uploaded files: never let a browser guess a type and run it
	app.use('/uploads', express.static(UPLOAD_DIR, { setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
	app.use('/api', routes);
	if (env.isProd) {
		const clientBuild = path.join(__dirname, '..', '..', 'client', 'dist');
		app.use(express.static(clientBuild));
		app.get('*', (req, res, next) => {
			if (req.path === '/api' || req.path.startsWith('/api/') || req.path === '/uploads' || req.path.startsWith('/uploads/')) {
				return next();
			}
			res.sendFile(path.join(clientBuild, 'index.html'), (error) => {
				if (error) next(error);
			});
		});
	}
	app.use(notFound);
	app.use(errorHandler);
	return app;
};

module.exports = createApp;
