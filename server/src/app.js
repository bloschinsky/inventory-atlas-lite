import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, databaseGeneration, databasePath, dataDir, db, openDatabase } from './db.js';
import { BulkReplaceRepository } from './repositories/bulkReplaceRepository.js';
import { CategoryRepository } from './repositories/categoryRepository.js';
import { ChecklistRepository } from './repositories/checklistRepository.js';
import { ChecklistRunRepository } from './repositories/checklistRunRepository.js';
import { CustomFieldRepository } from './repositories/customFieldRepository.js';
import { DashboardRepository } from './repositories/dashboardRepository.js';
import { DatabaseMetadataRepository } from './repositories/databaseMetadataRepository.js';
import { HierarchyRepository } from './repositories/hierarchyRepository.js';
import { ItemHistoryRepository } from './repositories/itemHistoryRepository.js';
import { ItemPhotoRepository } from './repositories/itemPhotoRepository.js';
import { ItemRelationRepository } from './repositories/itemRelationRepository.js';
import { ItemRepository } from './repositories/itemRepository.js';
import { ItemTemplateRepository } from './repositories/itemTemplateRepository.js';
import { DatabaseMaintenance } from './restore/databaseMaintenance.js';
import { RestoreStagingStore } from './restore/stagingStore.js';
import { maxUploadBytes, resetBackupDir, resetTokenTtlMs, safetyBackupDir, stagingDir, tokenTtlMs } from './restore/restoreConfig.js';
import { releaseCacheTtlMs, releaseRepository, updatePathUnitFile, updateRequestFile, updateStaleAfterMs, updateStartTimeoutMs, updateStatusFile } from './update/updateConfig.js';
import { resolveDeployment } from './update/deployment.js';
import { UpdateStatusStore } from './update/updateStatusStore.js';
import { SystemdUpdateTrigger } from './update/updateTrigger.js';
import { callbackPath, credentialsFile, dropboxConfig, googleDriveConfig, redirectUriOverride, serverTimezone, stateFile } from './cloudBackup/cloudBackupConfig.js';
import { CloudBackupScheduler } from './cloudBackup/cloudBackupScheduler.js';
import { JsonFileStore } from './cloudBackup/jsonFileStore.js';
import { removeBackground } from './integrations/backgroundRemoval.js';
import { DropboxStorageProvider } from './integrations/dropboxStorageProvider.js';
import { GitHubReleaseClient } from './integrations/githubReleaseClient.js';
import { GoogleDriveStorageProvider } from './integrations/googleDriveStorageProvider.js';
import { OpenAiCompatibleProvider } from './integrations/openAiCompatibleProvider.js';
import { OpenAiProvider } from './integrations/openAiProvider.js';
import { PublicWebClient } from './integrations/publicWebClient.js';
import { AiFieldService } from './services/aiFieldService.js';
import { AiItemAnalysisService } from './services/aiItemAnalysisService.js';
import { AiProviderService } from './services/aiProviderService.js';
import { AiSettingsService } from './services/aiSettingsService.js';
import { AiTranslationService } from './services/aiTranslationService.js';
import { ModelListCache } from './services/modelListCache.js';
import { BackupService } from './services/backupService.js';
import { BulkReplaceService } from './services/bulkReplaceService.js';
import { CategoryService } from './services/categoryService.js';
import { ChecklistRunService } from './services/checklistRunService.js';
import { ChecklistService } from './services/checklistService.js';
import { CloudBackupService, defaultCloudBackupState } from './services/cloudBackupService.js';
import { CloudAppSettingsService } from './services/cloudAppSettingsService.js';
import { CloudConnectionService } from './services/cloudConnectionService.js';
import { CustomFieldService } from './services/customFieldService.js';
import { DashboardService } from './services/dashboardService.js';
import { DatabaseMetadataService } from './services/databaseMetadataService.js';
import { ImageService } from './services/imageService.js';
import { ItemHistoryService } from './services/itemHistoryService.js';
import { ItemLifecycleService } from './services/itemLifecycleService.js';
import { ItemRelationService } from './services/itemRelationService.js';
import { ItemService } from './services/itemService.js';
import { HierarchyService } from './services/hierarchyService.js';
import { ItemTransferService } from './services/itemTransferService.js';
import { ItemTemplateService } from './services/itemTemplateService.js';
import { PhotoService } from './services/photoService.js';
import { ReportPresetService, emptyReportPresets } from './services/reportPresetService.js';
import { ReportService } from './services/reportService.js';
import { ResetService } from './services/resetService.js';
import { RestoreService } from './services/restoreService.js';
import { UpdateService } from './services/updateService.js';
import { UrlImportAiService } from './services/urlImportAiService.js';
import { UrlImportService } from './services/urlImportService.js';
import { BatchPhotoSourceService } from './services/batchPhotoSourceService.js';
import { errorHandler, maintenanceGuard } from './http/errorHandler.js';
import { createBatchItemUpload, createImageUpload, createRestoreUpload } from './http/uploads.js';
import { verifyImage } from './integrations/imageVerifier.js';
import { createAiRoutes } from './routes/aiRoutes.js';
import { createBackupRoutes } from './routes/backupRoutes.js';
import { createCapabilityRoutes } from './routes/capabilityRoutes.js';
import { createCategoryRoutes } from './routes/categoryRoutes.js';
import { createChecklistRoutes } from './routes/checklistRoutes.js';
import { createCloudBackupRoutes } from './routes/cloudBackupRoutes.js';
import { createDashboardRoutes } from './routes/dashboardRoutes.js';
import { createDatabaseMetadataRoutes } from './routes/databaseMetadataRoutes.js';
import { createFieldRoutes } from './routes/fieldRoutes.js';
import { createImageRoutes } from './routes/imageRoutes.js';
import { createItemRelationRoutes } from './routes/itemRelationRoutes.js';
import { createItemRoutes } from './routes/itemRoutes.js';
import { createItemTemplateRoutes } from './routes/itemTemplateRoutes.js';
import { createPhotoRoutes } from './routes/photoRoutes.js';
import { createReportPresetRoutes } from './routes/reportPresetRoutes.js';
import { createResetRoutes } from './routes/resetRoutes.js';
import { createSystemRoutes } from './routes/systemRoutes.js';
import { createUpdateRoutes } from './routes/updateRoutes.js';
import { createUrlImportRoutes } from './routes/urlImportRoutes.js';
import { createBatchPhotoSourceRoutes } from './routes/batchPhotoSourceRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createSecurityRoutes } from './routes/securityRoutes.js';
import { createAuthGate, securityHeaders } from './http/authGate.js';
import { createSecurity } from './auth/security.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/*
  The composition root: every repository, service, and route table is created here and receives its
  dependencies explicitly. Nothing below this file reaches for a module-level singleton.
*/
export function createApp({ production = false, instanceLabel = null, trustProxy = false, allowHttp = false } = {}) {
  const appVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

  const security = createSecurity(dataDir);

  const categoryRepository = new CategoryRepository(db);
  const customFieldRepository = new CustomFieldRepository(db);
  const itemRepository = new ItemRepository(db);
  const itemPhotoRepository = new ItemPhotoRepository(db);
  const itemTemplateRepository = new ItemTemplateRepository(db);
  const dashboardRepository = new DashboardRepository(db);
  const bulkReplaceRepository = new BulkReplaceRepository(db);
  const checklistRepository = new ChecklistRepository(db);
  const checklistRunRepository = new ChecklistRunRepository(db);
  const itemHistoryRepository = new ItemHistoryRepository(db);
  const itemRelationRepository = new ItemRelationRepository(db);

  // Restore and reset both replace the active database, so they share one maintenance state.
  const maintenance = new DatabaseMaintenance({
    db,
    // The connection lifecycle of the active database, which a restore or reset replaces as a whole.
    database: { path: databasePath, close: closeDatabase, open: openDatabase, generation: databaseGeneration },
    dataDir
  });
  const staging = new RestoreStagingStore({ stagingDir, tokenTtlMs });
  // Leftover staged uploads from a previous run are never resumable, so they are cleared at startup.
  staging.reset();
  staging.startSweepTimer();
  const restoreService = new RestoreService({ db, maintenance, staging, dataDir, safetyBackupDir });
  const resetService = new ResetService({ db, maintenance, dataDir, backupDir: resetBackupDir, tokenTtlMs: resetTokenTtlMs });

  const deployment = resolveDeployment();
  const updateService = new UpdateService({
    appVersion,
    deployment,
    releaseClient: new GitHubReleaseClient({
      owner: releaseRepository.owner,
      repository: releaseRepository.name,
      cacheTtlMs: releaseCacheTtlMs
    }),
    statusStore: new UpdateStatusStore({ file: updateStatusFile }),
    trigger: new SystemdUpdateTrigger({ requestFile: updateRequestFile, pathUnitFile: updatePathUnitFile }),
    startTimeoutMs: updateStartTimeoutMs,
    staleAfterMs: updateStaleAfterMs
  });

  const aiSettingsService = new AiSettingsService({ settingsPath: path.join(dataDir, 'ai-settings.json') });
  // OpenAI keeps its native adapter; every other preset speaks the generic OpenAI-compatible API.
  const aiProviderService = new AiProviderService({
    aiSettingsService,
    modelListCache: new ModelListCache(),
    createProvider: connection => (connection.provider === 'openai' ? new OpenAiProvider(connection) : new OpenAiCompatibleProvider(connection))
  });
  const categoryService = new CategoryService(categoryRepository);
  const customFieldService = new CustomFieldService(customFieldRepository, categoryService);
  const itemHistoryService = new ItemHistoryService({ itemHistoryRepository });
  const itemService = new ItemService({
    itemRepository, customFieldRepository, itemPhotoRepository, categoryRepository, itemHistoryService, itemRelationRepository,
    imageVerifier: verifyImage, writeGate: maintenance
  });
  const itemRelationService = new ItemRelationService({ itemRelationRepository, itemRepository });
  const itemTransferService = new ItemTransferService({ itemRepository, itemHistoryRepository, itemHistoryService });
  const itemLifecycleService = new ItemLifecycleService({ itemRepository, itemService, itemHistoryService });
  const bulkReplaceService = new BulkReplaceService({ bulkReplaceRepository, itemHistoryService });
  const databaseMetadataRepository = new DatabaseMetadataRepository(db);
  const databaseMetadataService = new DatabaseMetadataService({ databaseMetadataRepository });
  const hierarchyService = new HierarchyService({ hierarchyRepository: new HierarchyRepository(db), categoryRepository, databaseMetadataRepository });
  const itemTemplateService = new ItemTemplateService({ itemTemplateRepository, categoryRepository, customFieldRepository });
  const checklistService = new ChecklistService({ checklistRepository, checklistRunRepository, itemRepository });
  const checklistRunService = new ChecklistRunService({ checklistRepository, checklistRunRepository, itemRepository });
  const photoService = new PhotoService({ itemRepository, itemPhotoRepository });
  const reportService = new ReportService({ itemRepository, customFieldRepository, categoryRepository, itemService, itemRelationRepository });
  // Report presets belong to the installation: their own file, outside every inventory backup, restore, and reset.
  const reportPresetService = new ReportPresetService({
    store: new JsonFileStore({ file: path.join(dataDir, 'report-presets.json'), defaults: emptyReportPresets, strict: true }),
    customFieldRepository, categoryRepository
  });
  const dashboardService = new DashboardService({ dashboardRepository, categoryRepository });
  const imageService = new ImageService({ removeBackground });
  const aiItemAnalysisService = new AiItemAnalysisService({ aiProviderService, categoryRepository, customFieldRepository });
  const aiFieldService = new AiFieldService({ aiProviderService, categoryService, customFieldRepository });
  const aiTranslationService = new AiTranslationService({ aiProviderService, categoryRepository, customFieldRepository });
  const backupService = new BackupService({ db, maintenance });
  const urlImportService = new UrlImportService({ webClient: new PublicWebClient(), categoryRepository, customFieldRepository });
  // Image sources of Batch Add: its own fetcher, limited to the default web ports, with the batch photo verifier.
  const batchPhotoSourceService = new BatchPhotoSourceService({
    webClient: new PublicWebClient({ defaultPortOnly: true, userAgent: 'Mozilla/5.0 (compatible; InventoryAtlasLite; image import)' }),
    imageVerifier: verifyImage
  });
  const urlImportAiService = new UrlImportAiService({ urlImportService, aiProviderService, categoryRepository, customFieldRepository });

  // Cloud backup: provider adapters behind one connection service, credentials and state in their own files.
  const cloudCredentialsStore = new JsonFileStore({ file: credentialsFile, defaults: () => ({}) });
  // App credentials from the environment win; otherwise the ones entered in Settings are used.
  const cloudAppSettings = new CloudAppSettingsService({
    store: cloudCredentialsStore,
    environment: { dropbox: dropboxConfig, 'google-drive': googleDriveConfig }
  });
  const cloudConnectionService = new CloudConnectionService({
    providers: [
      new DropboxStorageProvider({ endpoints: dropboxConfig.endpoints, app: () => cloudAppSettings.resolve('dropbox') }),
      new GoogleDriveStorageProvider({ endpoints: googleDriveConfig.endpoints, app: () => cloudAppSettings.resolve('google-drive') })
    ],
    credentialsStore: cloudCredentialsStore,
    appSettings: cloudAppSettings,
    redirectUriOverride,
    callbackPath
  });
  const cloudBackupService = new CloudBackupService({
    backupService,
    connections: cloudConnectionService,
    stateStore: new JsonFileStore({ file: stateFile, defaults: defaultCloudBackupState }),
    timezone: serverTimezone
  });
  const cloudBackupScheduler = new CloudBackupScheduler({ cloudBackupService });
  cloudBackupScheduler.start();

  const imageUpload = createImageUpload();
  const restoreUpload = createRestoreUpload({ staging, maxUploadBytes });

  const app = express();
  app.disable('x-powered-by');
  // Forwarded headers are believed only from the proxies ATLAS_TRUST_PROXY names (see authConfig.js).
  app.set('trust proxy', trustProxy);
  app.use(securityHeaders);
  app.use(express.json({ limit: '1mb' }));
  // Every /api request passes the authentication and authorization boundary before any route table.
  app.use(createAuthGate({ authService: security.authService, apiTokenService: security.apiTokenService, allowHttp }));
  app.use(maintenanceGuard(maintenance));

  app.use(createAuthRoutes({ authService: security.authService }));
  app.use(createSecurityRoutes({ userAdminService: security.userAdminService, apiTokenService: security.apiTokenService }));

  app.use(createAiRoutes({ aiSettingsService, aiProviderService, aiItemAnalysisService, aiTranslationService, imageUpload }));
  app.use(createCapabilityRoutes({ aiSettingsService, urlImport: true, instanceLabel }));
  app.use(createImageRoutes({ imageService, imageUpload }));
  app.use(createCategoryRoutes({ categoryService }));
  app.use(createDashboardRoutes({ dashboardService }));
  app.use(createDatabaseMetadataRoutes({ databaseMetadataService }));
  app.use(createFieldRoutes({ customFieldService, aiFieldService }));
  app.use(createItemRoutes({ itemService, hierarchyService, bulkReplaceService, itemTransferService, itemLifecycleService, reportService, batchItemUpload: createBatchItemUpload() }));
  app.use(createItemRelationRoutes({ itemRelationService }));
  app.use(createReportPresetRoutes({ reportPresetService }));
  app.use(createUrlImportRoutes({ urlImportService, urlImportAiService }));
  app.use(createBatchPhotoSourceRoutes({ batchPhotoSourceService }));
  app.use(createItemTemplateRoutes({ itemTemplateService }));
  app.use(createChecklistRoutes({ checklistService, checklistRunService }));
  app.use(createPhotoRoutes({ photoService, imageUpload }));
  app.use(createSystemRoutes({ maintenance, db, appVersion }));
  app.use(createUpdateRoutes({ updateService }));
  app.use(createBackupRoutes({ backupService, maintenance, restoreService, restoreUpload }));
  app.use(createResetRoutes({ resetService }));
  app.use(createCloudBackupRoutes({ cloudBackupService, cloudConnectionService }));

  if (production) {
    app.use(express.static(path.join(root, 'dist')));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
  }
  app.use(errorHandler);

  return { app, staging, restoreService, resetService, updateService, cloudBackupScheduler, appVersion, security };
}
