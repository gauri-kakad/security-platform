const router = require('express').Router();
const { ResearchRun } = require('../models/platform');
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');
const { wrap, fail, str, sendCsv } = require('../utils/http');
const { execute, configFor, EXPERIMENTS } = require('../research/runner');
const { audit } = require('../services/audit');
const sockets = require('../sockets/socketManager');

router.use(protect, orgContext, requireOrgRole('admin', 'analyst', 'creator'));
const running = new Set();

router.get('/experiments', (req, res) => res.json({ experiments: Object.entries(EXPERIMENTS).map(([id, { run, ...e }]) => ({ id, ...e })) }));

router.post('/:id/run', wrap(async (req, res) => {
  const experiment = EXPERIMENTS[req.params.id];
  if (!experiment) fail(404, 'Unknown experiment');
  if (running.size) fail(409, 'Another experiment is running. Try again when it finishes.');
  const key = String(req.org._id);
  running.add(key);
  let run;
  try {
    run = await ResearchRun.create({ orgId: req.org._id, experiment: req.params.id, config: configFor(experiment, req.body.config), evidenceType: experiment.evidence, createdBy: req.user._id });
    await audit(req.org._id, req.user._id, 'research.run', req.params.id);
  } catch (e) { running.delete(key); throw e; }
  res.status(202).json({ runId: run._id });
  execute(req.params.id, run.config)
    .then(out => ResearchRun.updateOne({ _id: run._id }, { status: 'complete', results: out.results, durationMs: out.durationMs }))
    .catch(e => { console.error('[Research]', e.stack); return ResearchRun.updateOne({ _id: run._id }, { status: 'failed', error: e.message }); })
    .finally(() => { running.delete(key); sockets.emitToUser(req.user._id, 'research:done', { runId: String(run._id) }); });
}));

router.get('/runs', wrap(async (req, res) => {
  const filter = { orgId: req.org._id };
  if (str(req.query.experiment)) filter.experiment = str(req.query.experiment, 20);
  const rows = await ResearchRun.find(filter).populate('createdBy', 'name').sort({ createdAt: -1 }).limit(30).lean();
  res.json({ runs: rows.map(r => ({ id: r._id, experiment: r.experiment, status: r.status, headline: r.results?.headline, config: r.config, evidenceType: r.evidenceType, durationMs: r.durationMs, createdAt: r.createdAt, by: r.createdBy?.name })) });
}));

const load = async req => (await ResearchRun.findOne({ _id: req.params.runId, orgId: req.org._id }).lean()) || fail(404, 'Run not found');

router.get('/runs/:runId', wrap(async (req, res) => res.json({ run: await load(req) })));

router.get('/runs/:runId/export', wrap(async (req, res) => {
  const run = await load(req);
  if (run.status !== 'complete') fail(400, 'Run is not complete');
  const name = `experiment-${run.experiment}-${run._id}`;
  if (req.query.format === 'json') {
    res.setHeader('Content-Disposition', `attachment; filename="${name}.json"`);
    return res.json(run);
  }
  const rows = [['Evidence type', run.evidenceType], ['Configuration', JSON.stringify(run.config)], ['Run at', run.createdAt]];
  for (const t of run.results.tables) rows.push([], [t.title], t.columns, ...t.rows);
  rows.push([], ['Limitations'], ...run.results.notes.map(n => [n]));
  sendCsv(res, name, ['Experiment', EXPERIMENTS[run.experiment].title], rows);
}));

module.exports = router;
