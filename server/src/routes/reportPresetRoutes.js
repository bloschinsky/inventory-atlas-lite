import { Router } from 'express';

export const createReportPresetRoutes = ({ reportPresetService }) => {
  const router = Router();

  router.get('/api/report-presets', (_req, res) => res.json(reportPresetService.list()));
  router.post('/api/report-presets', (req, res) => res.status(201).json(reportPresetService.create(req.body)));
  router.put('/api/report-presets/:id', (req, res) => res.json(reportPresetService.update(req.params.id, req.body)));
  // ?revision= is the revision the person saw when they chose to delete.
  router.delete('/api/report-presets/:id', (req, res) => {
    reportPresetService.remove(req.params.id, Number(req.query.revision));
    res.status(204).end();
  });

  return router;
};
