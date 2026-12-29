import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OnboardingGuide } from './components/OnboardingGuide'
import { PageLoadBoundary, PanelLoadBoundary } from './components/PageLoadBoundary'
import { Sidebar } from './components/Sidebar'
import { demoSources, demoTasks } from './data/demo'
import { DashboardPage } from './pages/DashboardPage'
import { IndexedDbWorkspaceRepository } from './lib/repository'
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  scheduleBrowserNotifications,
  type BrowserNotificationPermission,
} from './lib/notifications'
import { loadWorkspace } from './lib/storage'
import { updateTaskWithHistory } from './lib/taskUpdates'
import { createIntakeResult, type IntakeInput } from './lib/intake'
import { ProxyDeepSeekExtractionService } from './lib/deepseekExtraction'
import { createReviewPersistence } from './lib/reviewPersistence'
import { createReviewWrites } from './lib/reviewWrites'
import { changeReviewArchive } from './recognition/reviewArchive'
import { applyDaySchedule } from './recognition/daySchedule'
import { applyReplyDeadline } from './recognition/replyDeadline'
import { updateEventTime } from './recognition/reviewEventTime'
import { clearReviewDependency } from './recognition/reviewDependencies'
import { buildManualEntry } from './recognition/manualEntry'
import { buildLocalRecognition } from './recognition/pipeline'
import { RECOGNITION_PIPELINE_VERSION } from './recognition/modelGateway'
import { RECOGNITION_VALIDATOR_VERSION } from './recognition/qualityValidator'
import { RECOGNITION_REPAIR_VERSION } from './recognition/repair'
import { RECOGNITION_ROUTER_VERSION } from './recognition/complexityRouter'
import { markOnboardingComplete, shouldShowOnboarding } from './lib/onboarding'
import { CapturePersistenceService } from './domain/v2/capture'
import { CanonicalWorkspaceRepository } from './domain/v2/repository'
import { commitDomainPlan } from './domain/v2/domainCommit'
import { buildReviewPlan, pendingEvents, setEventDisposition, reviewDraft, reviewPlanInput, reviewTask, setTaskSelection, toggleReviewMaterial } from './recognition/reviewState'
import { reviewTaskTimePoints } from './recognition/reviewSelection'
import { isReviewPlaceholder, mergeReviewIssue, mergeReviewItems, splitReviewIssue, splitReviewItem } from './recognition/reviewStructure'
import { confirmedContext } from './recognition/confirmedContext'
import { updateReviewItem } from './recognition/reviewEdits'
import {
  createManualMilestone,
  createIntegrationState,
  createWorkspaceData,
  syncTaskMilestone,
  updateDraftItem,
} from './lib/workspace'
import type { CourseBlock, Event, ExtractionDraft, IntegrationState, KnowledgeSettings, MigrationRecord, PageId, ParsedSuggestion, Project, RecognitionFeedbackRecord, Source, Task, WorkPackage, WorkspaceData } from './types'

const DraftReviewPanel = lazy(() => import('./components/DraftReviewPanel').then(module => ({ default: module.DraftReviewPanel })))
const IntakePanel = lazy(() => import('./components/IntakePanel').then(module => ({ default: module.IntakePanel })))
const TaskDetailPanel = lazy(() => import('./components/TaskDetailPanel').then(module => ({ default: module.TaskDetailPanel })))

const enqueue = createReviewWrites(globalThis.window)
const canonicalWorkspaceRepository = new CanonicalWorkspaceRepository()
const workspaceRepository = new IndexedDbWorkspaceRepository(canonicalWorkspaceRepository)
const capturePersistenceService = new CapturePersistenceService(canonicalWorkspaceRepository)
const deepSeekExtractionService = new ProxyDeepSeekExtractionService()

async function loadReviewWorkspace() {
  const view = await workspaceRepository.load()
  if (!view || (!view.drafts.length && !view.tasks.length)) return view
  const persisted = await canonicalWorkspaceRepository.load()
  const records = new Map(persisted?.extractionDrafts.map(item => [item.id, item]))
  const taskRecords = new Map(persisted?.tasks.map(item => [item.id, item]))
  return {
    ...view,
    ...confirmedContext(persisted),
    channelsByMaterial: new Map(persisted?.materials.flatMap(material =>
      material.submissionChannel ? [[material.id, material.submissionChannel] as const] : [])),
    tasks: view.tasks.map(task => reviewTask(task, taskRecords.get(task.id))),
    drafts: view.drafts.map(draft => reviewDraft(draft, records.get(draft.id), view.recognitionFeedback, view.events)),
  }
}

const InboxPage = lazy(() => import('./pages/InboxPage').then(module => ({ default: module.InboxPage })))
const TasksPage = lazy(() => import('./pages/TasksPage').then(module => ({ default: module.TasksPage })))
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((module) => ({ default: module.CalendarPage })))
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((module) => ({ default: module.LibraryPage })))
const ArchivePage = lazy(() => import('./pages/ArchivePage').then((module) => ({ default: module.ArchivePage })))
const KnowledgePage = lazy(() => import('./pages/KnowledgePage').then((module) => ({ default: module.KnowledgePage })))
const ReportsPage = lazy(() => import('./pages/ReportsPage').then((module) => ({ default: module.ReportsPage })))
const ServicesPage = lazy(() => import('./pages/ServicesPage').then((module) => ({ default: module.ServicesPage })))
const PrivacyPage = lazy(() => import('./pages/PrivacyPage').then((module) => ({ default: module.PrivacyPage })))

function App() {
  const [persistence] = useState(() => createReviewPersistence(canonicalWorkspaceRepository, view => workspaceRepository.save(view)))
  const [initialWorkspace] = useState(() => loadWorkspace(demoTasks, demoSources))
  const [currentPage, setCurrentPage] = useState<PageId>('today')
  const [venueChecks, setVenueChecks] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [eventNotes, setEventNotes] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [stageLabels, setStageLabels] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [channelsByMaterial, setChannelsByMaterial] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [tasks, setTasks] = useState<Task[]>(initialWorkspace.tasks)
  const [sources, setSources] = useState<Source[]>(initialWorkspace.sources)
  const [drafts, setDrafts] = useState<ExtractionDraft[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [courseBlocks, setCourseBlocks] = useState<CourseBlock[]>([])
  const [integrations, setIntegrations] = useState<IntegrationState>(() => createIntegrationState())
  const [knowledgeSettings, setKnowledgeSettings] = useState<KnowledgeSettings>({})
  const [workPackages, setWorkPackages] = useState<WorkPackage[]>([])
  const [events, setEvents] = useState<Event[]>([])
  const [migrationLog, setMigrationLog] = useState<MigrationRecord[]>([])
  const [recognitionFeedback, setRecognitionFeedback] = useState<RecognitionFeedbackRecord[]>([])
  const [legacyData, setLegacyData] = useState<Record<string, unknown>>({})
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const [storageError, setStorageError] = useState(false)
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(() => shouldShowOnboarding())
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; undo?: () => void; restore?: string[]; selectionError?: boolean } | null>(null)
  const [smartExtractionStatus, setSmartExtractionStatus] = useState<'checking' | 'connected' | 'unavailable'>('checking')
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(() => getBrowserNotificationPermission())
  const deliveredNotifications = useRef(new Set<string>())
  const submitting = useRef(false)
  const [confirming, setConfirming] = useState(false)
  const selectedTask =
    tasks.find((task) => task.id === selectedTaskId) ?? null

  const selectedDraft = drafts.find((draft) => draft.id === selectedDraftId) ?? null
  const pendingReviewCount = drafts.reduce(
    (count, draft) => draft.workflowStatus === 'archived' ? count : count
      + draft.items.filter((item) => item.status === '待确认').length
      + pendingEvents(draft, events, recognitionFeedback).length,
    0,
  )
  const selectedDraftSource = selectedDraft
    ? sources.find((source) => source.id === selectedDraft.sourceId) ?? null
    : null
  const workspace = useMemo(
    () => createWorkspaceData(tasks, sources, drafts, projects, courseBlocks, integrations, knowledgeSettings, workPackages, events, migrationLog, recognitionFeedback, legacyData),
    [courseBlocks, drafts, events, integrations, knowledgeSettings, legacyData, migrationLog, projects, recognitionFeedback, sources, tasks, workPackages],
  )

  const persistEdits = useCallback(() => persistence.save(workspace, { tasks, sources, drafts, projects }),
    [drafts, persistence, projects, sources, tasks, workspace])

  const applyWorkspaceView = useCallback((saved: WorkspaceData & { venueChecks?: ReadonlyMap<string, string>; eventNotes?: ReadonlyMap<string, string>; stageLabels?: ReadonlyMap<string, string>; channelsByMaterial?: ReadonlyMap<string, string> }) => {
    persistence.loaded(saved)
    setVenueChecks(saved.venueChecks ?? new Map())
    setEventNotes(saved.eventNotes ?? new Map())
    setStageLabels(saved.stageLabels ?? new Map())
    setChannelsByMaterial(saved.channelsByMaterial ?? new Map())
    setTasks(saved.tasks)
    setSources(saved.sources)
    setDrafts(saved.drafts)
    setProjects(saved.projects)
    setCourseBlocks(saved.courseBlocks)
    setIntegrations(saved.integrations)
    setKnowledgeSettings(saved.knowledgeSettings)
    setWorkPackages(saved.workPackages)
    setEvents(saved.events)
    setMigrationLog(saved.migrationLog)
    setRecognitionFeedback(saved.recognitionFeedback)
    setLegacyData(saved.legacyData)
  }, [persistence])

  useEffect(() => {
    let active = true
    void deepSeekExtractionService.status().then((status) => {
      if (active) setSmartExtractionStatus(status.configured ? 'connected' : 'unavailable')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    const hydrate = async () => {
      try {
        const saved = await loadReviewWorkspace()
        if (!active) return
        if (saved) {
          applyWorkspaceView(saved)
        } else {
          await workspaceRepository.save(
            createWorkspaceData(initialWorkspace.tasks, initialWorkspace.sources),
          )
        }
      } catch {
        if (active) setStorageError(true)
      } finally {
        if (active) setWorkspaceReady(true)
      }
    }
    void hydrate()
    return () => {
      active = false
    }
  }, [applyWorkspaceView, initialWorkspace.sources, initialWorkspace.tasks])

  useEffect(() => {
    if (!workspaceReady || storageError) return
    void enqueue(persistEdits).catch(() => setStorageError(true))
  }, [persistEdits, storageError, workspaceReady])

  useEffect(() => {
    const openIntake = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === 'n' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.target === document.body
      ) {
        setIntakeOpen(true)
      }
    }
    window.addEventListener('keydown', openIntake)
    return () => window.removeEventListener('keydown', openIntake)
  }, [])

  useEffect(() => {
    if (notificationPermission !== 'granted') return
    return scheduleBrowserNotifications(tasks, deliveredNotifications.current, () => {
      setNotice({ text: '浏览器通知发送失败，请检查网站通知权限。' })
    })
  }, [notificationPermission, tasks])

  useEffect(() => {
    const refreshPermission = () => {
      setNotificationPermission(getBrowserNotificationPermission())
    }
    window.addEventListener('focus', refreshPermission)
    document.addEventListener('visibilitychange', refreshPermission)
    return () => {
      window.removeEventListener('focus', refreshPermission)
      document.removeEventListener('visibilitychange', refreshPermission)
    }
  }, [])

  const handleRequestNotificationPermission = async () => {
    const permission = await requestBrowserNotificationPermission()
    setNotificationPermission(permission)
    return permission
  }

  const handleComplete = (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId)
    if (!task) return
    const nextTask = updateTaskWithHistory(task, { status: '已完成' })
    setTasks((current) => current.map((candidate) => candidate.id === taskId ? nextTask : candidate))
    if (task.projectId) {
      setProjects((current) => current.map((project) => project.id === task.projectId
        ? syncTaskMilestone(project, nextTask)
        : project))
    }
    setSelectedTaskId(null)
    setNotice({
      text: '任务已完成。',
      undo: () => {
        const undoAt = new Date().toISOString()
        setTasks((current) => current.map((candidate) => candidate.id === taskId
          ? updateTaskWithHistory(candidate, { status: task.status }, undoAt)
          : candidate))
        if (task.projectId) {
          setProjects((current) => current.map((project) => project.id === task.projectId
            ? syncTaskMilestone(project, { ...nextTask, status: task.status, updatedAt: undoAt })
            : project))
        }
      },
    })
  }

  const handleStart = (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId)
    if (!task || task.status !== '待开始') return
    handleUpdateTask(taskId, { status: '进行中' })
    setNotice({ text: '已开始任务，首页会优先帮助你收尾。' })
  }

  const handleSnooze = (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId)
    if (!task) return
    const nextMorning = new Date()
    nextMorning.setDate(nextMorning.getDate() + 1)
    nextMorning.setHours(9, 0, 0, 0)
    handleUpdateTask(taskId, { snoozedUntil: nextMorning.toISOString() })
    setNotice({
      text: '已稍后到明天 09:00；到时会重新参与首页排序。',
      undo: () => handleUpdateTask(taskId, { snoozedUntil: task.snoozedUntil }),
    })
  }

  const handleTogglePin = (taskId: string) => {
    const task = tasks.find((candidate) => candidate.id === taskId)
    if (!task) return
    const now = new Date()
    const pinned = task.pinnedUntil && new Date(task.pinnedUntil).getTime() > now.getTime()
    const pinnedUntil = pinned
      ? undefined
      : new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
    handleUpdateTask(taskId, { pinnedUntil })
    setNotice({ text: pinned ? '已取消置顶。' : '已置顶 7 天；你可以随时取消。' })
  }

  const handleUpdateTask = (taskId: string, patch: Partial<Task>) => {
    const task = tasks.find((candidate) => candidate.id === taskId)
    if (!task) return
    const nextTask = updateTaskWithHistory(task, patch)
    setTasks((current) => current.map((candidate) => candidate.id === taskId ? nextTask : candidate))
    if (task.projectId) {
      setProjects((current) => current.map((project) => project.id === task.projectId
        ? syncTaskMilestone(project, nextTask)
        : project))
    }
  }

  const openDraftReview = (draftId: string, message: string) => {
    setIntakeOpen(false)
    setCurrentPage('inbox')
    setSelectedDraftId(draftId)
    setNotice({ text: message })
  }

  const handleIntakeInput = async (input: IntakeInput) => {
    const localResult = createIntakeResult(input)
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const localRecognition = input.manualSuggestion
      ? buildManualEntry(input.manualSuggestion, input.content, timezone)
      : buildLocalRecognition({
          sourceType: input.sourceType,
          sourceTitle: input.sourceTitle ?? input.fileName ?? localResult.source.title,
          content: input.content,
          referenceTime: input.now ?? new Date(),
          timezone, projects, tasks,
        })
    const captureRequest = {
      operationId: crypto.randomUUID(),
      sourceType: input.sourceType,
      title: input.sourceTitle ?? input.fileName ?? localResult.source.title,
      rawText: input.content,
      provider: input.manualSuggestion ? 'manual' as const : 'deepseek' as const,
      modelName: input.manualSuggestion ? 'manual-entry' : 'deepseek-v4-flash',
      promptVersion: input.manualSuggestion ? null : localRecognition.promptVersion,
      pipelineVersion: input.manualSuggestion ? 'manual-entry-v1' : `${RECOGNITION_PIPELINE_VERSION}|validator=${RECOGNITION_VALIDATOR_VERSION}|repair=${RECOGNITION_REPAIR_VERSION}|router=${RECOGNITION_ROUTER_VERSION}`,
      sourceLegacyData: {
        contentPreview: localResult.source.contentPreview,
        url: input.url ?? null,
        originalFileName: input.fileName ?? null,
        mimeType: input.mimeType ?? null,
        fileSize: input.fileSize ?? null,
        parserVersion: localResult.source.parserVersion ?? null,
      },
      now: input.now?.toISOString(),
    }
    try {
      const handle = await enqueue(() => capturePersistenceService.beginCapture(captureRequest))
      const recognitionResult = await capturePersistenceService.recognize(
        handle,
        input.manualSuggestion
          ? async () => localRecognition
          : async () => deepSeekExtractionService.recognize(input, { projects, tasks }),
      )
      const saved = await loadReviewWorkspace()
      if (saved) applyWorkspaceView(saved)
      if (!input.manualSuggestion) setSmartExtractionStatus('connected')
      openDraftReview(
        handle.draftId,
        input.manualSuggestion
          ? '已保存手填内容，请核对后加入任务。'
          : `${recognitionResult.modelName} 已生成可编辑建议；来源已在请求前安全保存。`,
      )
    } catch (error) {
      if (input.manualSuggestion) throw new Error('手动任务暂未完成保存，请保留填写内容并检查本机存储。', { cause: error })
      setSmartExtractionStatus('unavailable')
      const reason = error instanceof Error ? error.message : 'DeepSeek 智能整理暂时不可用'
      try {
        const canonical = await canonicalWorkspaceRepository.load()
        const failedSource = canonical?.sources.find((source) => source.legacyData?.captureOperationId === captureRequest.operationId)
        if (!failedSource) throw new Error('CAPTURE_SOURCE_NOT_FOUND_AFTER_FAILURE', { cause: error })
        const retry = await capturePersistenceService.beginRetry(failedSource.id, {
          provider: 'local-rules',
          modelName: 'local-rules',
          promptVersion: localRecognition.promptVersion,
          pipelineVersion: 'source-before-ai-local-fallback-v1',
        })
        await capturePersistenceService.recognize(retry, async () => localRecognition)
        const saved = await loadReviewWorkspace()
        if (saved) applyWorkspaceView(saved)
        openDraftReview(retry.draftId, '云端整理不可用。原文已保存，请核对本机识别建议。')
      } catch {
        const saved = await loadReviewWorkspace().catch(() => null)
        if (saved) applyWorkspaceView(saved)
        setStorageError(true)
        setNotice({ text: `${reason}；来源保存状态需要检查，请勿重复关闭页面。` })
      }
    }
  }

  const handleQuickCapture = async (content: string) => {
    await handleIntakeInput({ sourceType: 'text', content })
  }

  const handleUpdateDraft = (
    draftId: string,
    itemId: string,
    patch: Partial<ParsedSuggestion>,
    status?: '待确认' | '已确认' | '已拒绝',
  ) => {
    if (patch.materials && (patch.materials.length > 20 || patch.materials.some(name => name.length > 100))) {
      setNotice({ text: '每个任务最多保留 20 项材料，每个名称不超过 100 字。' })
      return
    }
    const draft = drafts.find(candidate => candidate.id === draftId)
    const item = draft?.items.find(candidate => candidate.id === itemId)
    if (!draft || !item) return
    const changes = patch.title && (isReviewPlaceholder(item) || item.suggestion.nextAction === item.suggestion.title)
      ? { nextAction: patch.title, ...patch } : patch
    const now = new Date().toISOString()
    const edited = updateReviewItem(draft, itemId, changes, status, now)
    if (edited === draft && !status && Object.entries(changes).some(([field, value]) => item.suggestion[field as keyof ParsedSuggestion] !== value)) {
      setNotice({ text: '修改超出识别建议的容量，当前内容已保留，请缩短后再试。' })
      return
    }
    setDrafts(current => current.map(candidate =>
      candidate.id === draftId ? updateReviewItem(candidate, itemId, changes, status, now) : candidate,
    ))
    if (Object.keys(patch).length > 0 || status === '已拒绝') {
      const action = status === '已拒绝' ? 'rejected' : 'modified'
      setRecognitionFeedback((current) => [...current, {
        id: `feedback-${Date.now()}-${current.length}`,
        draftId,
        originalKind: `task:${itemId}`,
        correctedKind: status === '已拒绝' ? 'rejected' : `fields:${Object.keys(patch).sort().join(',')}`,
        action,
        createdAt: new Date().toISOString(),
      }])
    }
  }

  const handleProjectChoice = (draftId: string, value: string) => {
    setDrafts((current) => current.map((draft) => {
      if (draft.id !== draftId || !draft.recognitionResult) return draft
      const existingProjectId = value.startsWith('existing:') ? value.slice('existing:'.length) : null
      const decision = existingProjectId
        ? 'existing_project'
        : value === 'new_project' || value === 'standalone_task' || value === 'uncertain'
          ? value
          : 'uncertain'
      return {
        ...draft,
        recognitionResult: {
          ...draft.recognitionResult,
          projectMatch: {
            ...draft.recognitionResult.projectMatch,
            decision,
            matchedProjectId: existingProjectId,
            confidence: 1,
            reasons: ['由用户在确认页选择'],
          },
        },
        updatedAt: new Date().toISOString(),
      }
    }))
  }

  const handleKeepExplicit = (draftId: string) => {
    setDrafts((current) => current.map((draft) => {
      if (draft.id !== draftId || !draft.recognitionResult) return draft
      const recognizedTasks = [
        ...draft.recognitionResult.standaloneTasks,
        ...draft.recognitionResult.milestones.flatMap((milestone) => [
          ...milestone.tasks,
          ...milestone.workPackages.flatMap((workPackage) => workPackage.tasks),
        ]),
      ]
      const explicitIds = new Set(recognizedTasks.filter((task) => task.inferenceLevel === 'explicit').map((task) => task.tempId))
      const now = new Date().toISOString()
      const next = draft.items.reduce((candidate, item) => (
        item.status === '待确认' && !explicitIds.has(item.suggestion.id)
          ? updateDraftItem(candidate, item.id, {}, '已拒绝', now)
          : candidate
      ), draft)
      return next
    }))
    setNotice({ text: '已移除强推断和可选建议；原文明确事项仍待你确认。' })
  }

  const handleMoveRecognizedTask = (draftId: string, taskTempId: string, milestoneTempId: string) => {
    setDrafts((current) => current.map((draft) => {
      if (draft.id !== draftId || !draft.recognitionResult) return draft
      let movedTask = draft.recognitionResult.standaloneTasks.find((task) => task.tempId === taskTempId)
      for (const milestone of draft.recognitionResult.milestones) {
        movedTask ??= milestone.tasks.find((task) => task.tempId === taskTempId)
        movedTask ??= milestone.workPackages.flatMap((workPackage) => workPackage.tasks).find((task) => task.tempId === taskTempId)
      }
      if (!movedTask || !draft.recognitionResult.milestones.some((milestone) => milestone.tempId === milestoneTempId)) return draft
      return {
        ...draft,
        recognitionResult: {
          ...draft.recognitionResult,
          standaloneTasks: draft.recognitionResult.standaloneTasks.filter((task) => task.tempId !== taskTempId),
          milestones: draft.recognitionResult.milestones.map((milestone) => ({
            ...milestone,
            tasks: [
              ...milestone.tasks.filter((task) => task.tempId !== taskTempId),
              ...(milestone.tempId === milestoneTempId ? [{ ...movedTask!, parentTempId: null }] : []),
            ],
            workPackages: milestone.workPackages.map((workPackage) => ({
              ...workPackage,
              tasks: workPackage.tasks.filter((task) => task.tempId !== taskTempId),
            })),
          })),
        },
        updatedAt: new Date().toISOString(),
      }
    }))
    setNotice({ text: '已调整识别草稿中的阶段；正式任务尚未创建。' })
    setRecognitionFeedback((current) => [...current, {
      id: `feedback-${Date.now()}-${current.length}`,
      draftId,
      originalKind: `task:${taskTempId}`,
      correctedKind: `milestone:${milestoneTempId}`,
      action: 'moved',
      createdAt: new Date().toISOString(),
    }])
  }

  const handleEventDisposition = (draftId: string, eventId: string, decision: 'ignored' | 'restored') => {
    if (submitting.current) return
    const draft = drafts.find(candidate => candidate.id === draftId)
    if (!draft) return
    const changed = setEventDisposition(draft, events, recognitionFeedback, eventId, decision)
    if (changed.error) return setNotice({ text: changed.error })
    const feedback = changed.feedback
    if (!feedback) return
    setDrafts(current => current.map(item => item.id === draftId ? changed.draft : item))
    setRecognitionFeedback(current => [...current, feedback])
    setNotice(null)
    if (decision === 'restored') setSelectedDraftId(draftId)
  }

  const handleToggleRecognitionEntity = (draftId: string, kind: 'event' | 'material' | 'timePoint', tempId: string, selected: boolean) => {
    setDrafts((current) => current.map((draft) => {
      if (draft.id !== draftId || !draft.recognitionResult) return draft
      if (kind === 'material') return toggleReviewMaterial(draft, tempId, selected)
      const timePoint = kind === 'timePoint' ? draft.recognitionResult.timePoints.find((item) => item.tempId === tempId) : undefined
      return {
        ...draft,
        items: timePoint ? draft.items.map((item) => item.status === '待确认' && reviewTaskTimePoints(draft.recognitionResult!, item.suggestion.id).some(point => point.tempId === timePoint.tempId && point.type.endsWith('_deadline'))
            ? { ...item, suggestion: { ...item.suggestion, deadline: selected ? timePoint.normalizedValue ?? '' : '' } }
            : item) : draft.items,
        recognitionResult: {
          ...draft.recognitionResult,
          events: kind === 'event' ? draft.recognitionResult.events.map((item) => item.tempId === tempId ? { ...item, selected } : item) : draft.recognitionResult.events,
          timePoints: kind === 'timePoint' ? draft.recognitionResult.timePoints.map((item) => item.tempId === tempId ? { ...item, selected } : item) : draft.recognitionResult.timePoints,
        },
        updatedAt: new Date().toISOString(),
      }
    }))
  }

  const handleToggleDraftItemSelection = (draftId: string, itemId: string, selected: boolean) => {
    setNotice(current => current?.selectionError ? null : current)
    setDrafts(current => current.map(draft => draft.id === draftId ? setTaskSelection(draft, itemId, selected) : draft))
  }

  const handleSplitDraftItem = (draftId: string, itemId: string) => {
    const draft = drafts.find(item => item.id === draftId)
    if (!draft) return
    const issue = splitReviewIssue(draft, itemId)
    if (issue) return setNotice({ text: issue })
    const now = new Date().toISOString()
    setDrafts(current => current.map(candidate => candidate.id === draftId ? splitReviewItem(candidate, itemId, now) : candidate))
    setRecognitionFeedback((current) => [...current, { id: `feedback-${Date.now()}-${current.length}`, draftId, originalKind: `task:${itemId}`, correctedKind: 'two_tasks', action: 'split', createdAt: new Date().toISOString() }])
    setNotice({ text: '已拆成两条待确认任务，请分别核对标题、时间和材料。' })
  }

  const handleMergeDraftItems = (draftId: string, sourceItemId: string, targetItemId: string) => {
    const draft = drafts.find(item => item.id === draftId)
    if (!draft) return
    const issue = mergeReviewIssue(draft, sourceItemId, targetItemId)
    if (issue) return setNotice({ text: issue })
    const now = new Date().toISOString()
    setDrafts(current => current.map(candidate => candidate.id === draftId ? mergeReviewItems(candidate, sourceItemId, targetItemId, now) : candidate))
    setRecognitionFeedback((current) => [...current, { id: `feedback-${Date.now()}-${current.length}`, draftId, originalKind: `task:${sourceItemId}`, correctedKind: `task:${targetItemId}`, action: 'merged', createdAt: new Date().toISOString() }])
    setNotice({ text: '已合并到目标建议；原建议保留为已拒绝记录，可追溯。' })
  }

  const confirmDrafts = async (ids: string[], itemId?: string) => {
    if (submitting.current) return
    submitting.current = true
    setConfirming(true)
    let addedTasks = 0
    let addedEvents = 0
    let savedCount = 0
    let selectionError = false
    let error = ''
    try {
      // Flush the review once. Re-saving a stale view for each draft could overwrite
      // the previous confirmation before IndexedDB has been read back.
      await enqueue(persistEdits)
      for (const id of new Set(ids)) {
        const draft = drafts.find(candidate => candidate.id === id)
        if (!draft?.recognitionResult || draft.workflowStatus === 'archived') continue
        const review = reviewPlanInput(draft, events, itemId, recognitionFeedback)
        const selection = review.selection
        if (!selection || (!selection.taskTempIds.length && !selection.eventTempIds.length)) {
          selectionError = true
          error = review.error || '请先选择任务或活动。'
          break
        }
        const canonical = await canonicalWorkspaceRepository.load()
        if (!canonical) throw new Error('WORKSPACE_V8_NOT_INITIALIZED')
        const plan = buildReviewPlan(canonical, id, selection)
        const committed = await commitDomainPlan(canonicalWorkspaceRepository, plan)
        if (!committed.extractionDrafts.find(item => item.id === id)?.commitOperationIds.includes(plan.operationId)) {
          throw new Error('DOMAIN_COMMIT_NOT_VERIFIED')
        }
        savedCount++
        addedTasks += plan.create.tasks.filter(created => !canonical.tasks.some(previous => previous.id === created.id)).length
        addedEvents += plan.create.events.length
      }
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : ''
      error = /PARENT_REQUIRED|DEPENDENCY_REQUIRED/u.test(code)
        ? '任务有未加入的上级或前置事项，请一起勾选并核对依赖。'
        : '这份建议未能确认，请检查时间和事项之间的关系。'
    }
    try {
      if (savedCount) {
        const saved = await loadReviewWorkspace()
        if (!saved) throw new Error('READBACK_MISSING')
        applyWorkspaceView(saved)
        const remaining = saved.drafts.find(candidate => candidate.id === ids[0])
        if (!error && (!itemId || remaining?.status === '已确认')) {
          setSelectedDraftId(null)
          setCurrentPage(addedTasks ? 'today' : 'calendar')
        }
      }
      const summary = savedCount ? '已加入 ' + addedTasks + ' 项任务、' + addedEvents + ' 个活动。' : ''
      setNotice({ text: summary + error, selectionError: selectionError && !savedCount })
    } catch {
      setNotice({ text: '已提交，但重新读取失败。请刷新后核对，勿重复提交。' })
    } finally {
      submitting.current = false
      setConfirming(false)
    }
  }

  const handleArchiveDrafts = async (ids: string[], archive = true) => {
    if (submitting.current) return
    const change = changeReviewArchive(drafts, sources, events, ids, archive, new Date().toISOString())
    if (!change.changed.length) return
    submitting.current = true
    setConfirming(true)
    setNotice({ text: archive ? '正在保存归档…' : '正在恢复草稿…' })
    try {
      const next = { ...workspace, drafts: change.drafts, sources: change.sources, savedAt: new Date().toISOString() }
      await enqueue(() => persistence.save(next, { tasks, sources: change.sources, drafts: change.drafts, projects }))
      setDrafts(change.drafts)
      setSources(change.sources)
      if (archive && selectedDraftId && change.changed.includes(selectedDraftId)) setSelectedDraftId(null)
      setNotice(archive
        ? { text: '已归档 ' + change.changed.length + ' 份草稿，没有删除来源。', restore: change.changed }
        : { text: '已恢复 ' + change.changed.length + ' 份草稿。' })
    } catch {
      setNotice({ text: '这次更改未保存，草稿保持原样，请重试。' })
    } finally {
      submitting.current = false
      setConfirming(false)
    }
  }

  const handleImportWorkspace = async (serialized: string) => {
    const imported = await enqueue(() => workspaceRepository.importAndReplace(serialized))
    applyWorkspaceView(await loadReviewWorkspace() ?? imported)
    setNotice({ text: '已导入 JSON 备份。' })
  }

  const handleExportWorkspace = async () => enqueue(() => workspaceRepository.exportCurrentJson())

  const handleClearWorkspace = async () => {
    try {
      await enqueue(() => workspaceRepository.clear())
    } catch {
      setNotice({ text: '清空失败，本机数据尚未确认清除。' })
      return
    }
    persistence.loaded()
    setChannelsByMaterial(new Map())
    setTasks([])
    setSources([])
    setDrafts([])
    setProjects([])
    setCourseBlocks([])
    setIntegrations(createIntegrationState())
    setKnowledgeSettings({})
    setWorkPackages([])
    setEvents([])
    setMigrationLog([])
    setRecognitionFeedback([])
    setLegacyData({})
    setNotice({ text: '已清空本机工作区。' })
  }

  const handleExportMigrationBackup = async () => {
    const serialized = await workspaceRepository.exportLatestMigrationBackup()
    if (!serialized) {
      setNotice({ text: '当前没有可导出的 Schema 迁移前备份。' })
      return
    }
    const url = URL.createObjectURL(new Blob([serialized], { type: 'application/json;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `student-affairs-migration-backup-${new Date().toISOString().slice(0, 10)}.json`
    anchor.click()
    URL.revokeObjectURL(url)
    setNotice({ text: '已导出迁移前备份；回滚前请先保留当前备份。' })
  }

  const renderPage = () => {
    switch (currentPage) {
      case 'today':
        return (
          <DashboardPage
            stageLabels={stageLabels}
            tasks={tasks}
            projects={projects}
            pendingReviewCount={pendingReviewCount}
            onQuickCapture={handleQuickCapture}
            onOpenIntake={() => setIntakeOpen(true)}
            onOpenTask={(task) => setSelectedTaskId(task.id)}
            onCompleteTask={handleComplete}
            onStartTask={handleStart}
            onSnoozeTask={handleSnooze}
            onTogglePinTask={handleTogglePin}
            onShowTasks={() => setCurrentPage('tasks')}
            onShowInbox={() => setCurrentPage('inbox')}
            smartExtractionStatus={smartExtractionStatus}
          />
        )
      case 'inbox':
        return <InboxPage
          feedback={recognitionFeedback}
          onRestoreEvent={(draftId, eventId) => handleEventDisposition(draftId, eventId, 'restored')}
          drafts={drafts}
          sources={sources}
          onOpenDraft={setSelectedDraftId}
          onConfirmDrafts={(draftIds) => void confirmDrafts(draftIds)}
          events={events}
          busy={confirming}
          onArchiveDrafts={ids => void handleArchiveDrafts(ids)}
          onRestoreDraft={id => void handleArchiveDrafts([id], false)}
          onOpenManual={() => setIntakeOpen(true)}
        />
      case 'tasks':
        return (
          <TasksPage
            stageLabels={stageLabels}
            tasks={tasks}
            projects={projects}
            onOpenTask={(task) => setSelectedTaskId(task.id)}
            onCompleteTask={handleComplete}
          />
        )
      case 'calendar':
        return (
          <CalendarPage
            venueChecks={venueChecks}
            eventNotes={eventNotes}
            stageLabels={stageLabels}
            tasks={tasks}
            events={events}
            courseBlocks={courseBlocks}
            onOpenTask={(task) => setSelectedTaskId(task.id)}
            onAddCourseBlock={(block) => setCourseBlocks((current) => [...current, block])}
            onRemoveCourseBlock={(blockId) => setCourseBlocks((current) => current.filter((block) => block.id !== blockId))}
          />
        )
      case 'library':
        return <LibraryPage sources={sources} onMarkIndependent={(sourceId) => {
          setSources((current) => current.map((source) => source.id === sourceId
            ? { ...source, duplicateReviewStatus: '保留为独立来源' }
            : source))
          setNotice({ text: '已保留为独立来源；系统未合并或删除任何内容。' })
        }} />
      case 'archive':
        return <ArchivePage
          tasks={tasks}
          projects={projects}
          workPackages={workPackages}
          events={events}
          onExport={handleExportWorkspace}
          onImport={handleImportWorkspace}
          onClear={handleClearWorkspace}
          onAddMilestone={(projectId, title, dueAt) => setProjects((current) => current.map((project) => project.id === projectId
            ? { ...project, milestones: [...project.milestones, createManualMilestone(projectId, title, dueAt)], updatedAt: new Date().toISOString() }
            : project))}
          onToggleMilestone={(projectId, milestoneId) => setProjects((current) => current.map((project) => project.id === projectId
            ? {
                ...project,
                milestones: project.milestones.map((milestone) => milestone.id === milestoneId
                  ? { ...milestone, status: milestone.status === '已完成' ? '待完成' : '已完成' }
                  : milestone),
                updatedAt: new Date().toISOString(),
              }
            : project))}
        />
      case 'knowledge':
        return <KnowledgePage
          tasks={tasks}
          sources={sources}
          projects={projects}
          localSearchAuthorizedAt={knowledgeSettings.localSearchAuthorizedAt}
          onSaveLocalAuthorization={() => setKnowledgeSettings({ localSearchAuthorizedAt: new Date().toISOString() })}
          onClearLocalAuthorization={() => {
            setKnowledgeSettings({})
            setNotice({ text: '已撤销本地检索授权。' })
          }}
        />
      case 'reports':
        return <ReportsPage tasks={tasks} projects={projects} />
      case 'services':
        return <ServicesPage
          workspace={workspace}
          syncState={integrations.sync}
          webMonitors={integrations.webMonitors}
          onUpdateWebMonitors={(webMonitors) => setIntegrations((current) => ({ ...current, webMonitors }))}
          connectionIntents={integrations.connectionIntents}
          onUpdateConnectionIntents={(connectionIntents) => setIntegrations((current) => ({ ...current, connectionIntents }))}
          onUpdateSyncState={(patch) => setIntegrations((current) => ({
            ...current,
            sync: { ...current.sync, ...patch },
          }))}
          onReplaceWorkspace={(record, endpoint) => {
            const imported = workspaceRepository.importJson(JSON.stringify(record.workspace))
            setChannelsByMaterial(new Map())
            setTasks(imported.tasks)
            setSources(imported.sources)
            setDrafts(imported.drafts)
            setProjects(imported.projects)
            setCourseBlocks(imported.courseBlocks)
            setKnowledgeSettings(imported.knowledgeSettings)
            setIntegrations({
              ...imported.integrations,
              sync: {
                endpoint,
                lastRemoteRevision: record.revision,
                lastSyncedAt: record.updatedAt,
              },
            })
          }}
        />
      case 'privacy':
        return <PrivacyPage workspace={workspace} onOpenArchive={() => setCurrentPage('archive')} onExportMigrationBackup={() => void handleExportMigrationBackup()} />
    }
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <Sidebar
        currentPage={currentPage}
        pendingReviewCount={pendingReviewCount}
        onNavigate={setCurrentPage}
        onOpenIntake={() => setIntakeOpen(true)}
        onOpenGuide={() => setGuideOpen(true)}
      />
      <div id="main-content" className="content-shell" tabIndex={-1}>
        <PageLoadBoundary key={currentPage} onRetry={() => window.location.reload()}>
          <Suspense fallback={<main className="page page-loading" role="status">正在打开页面…</main>}>
            {renderPage()}
          </Suspense>
        </PageLoadBoundary>
      </div>

      {!workspaceReady && <div className="workspace-status" role="status">正在恢复本机工作区…</div>}
      {storageError && <div className="workspace-status error" role="alert">本机数据库暂不可用；本次更改可能无法在刷新后保留。</div>}
      {notice && !selectedDraft && <div className="app-toast" role="status"><span>{notice.text}</span>{notice.restore && <button type="button" onClick={() => void handleArchiveDrafts(notice.restore ?? [], false)}>撤销</button>}{notice.undo && <button type="button" onClick={() => { notice.undo?.(); setNotice(null) }}>撤销</button>}<button type="button" onClick={() => setNotice(null)} aria-label="关闭提示">×</button></div>}

      {intakeOpen && (
        <PanelLoadBoundary label="录入面板" onClose={() => setIntakeOpen(false)}>
          <IntakePanel
            onClose={() => setIntakeOpen(false)}
            onSubmitIntake={handleIntakeInput}
            smartExtractionStatus={smartExtractionStatus}
          />
        </PanelLoadBoundary>
      )}
      {selectedDraft && (
        <PanelLoadBoundary key={selectedDraft.id} label="确认面板" onClose={() => { if (!submitting.current) setSelectedDraftId(null) }}>
        <DraftReviewPanel
          draft={selectedDraft}
          savedEvents={events}
          feedback={recognitionFeedback}
          onEventDecision={(eventId, decision) => handleEventDisposition(selectedDraft.id, eventId, decision)}
          confirming={confirming}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          source={selectedDraftSource}
          onArchive={() => void handleArchiveDrafts([selectedDraft.id])}
          onClose={() => { if (!submitting.current) setSelectedDraftId(null) }}
          onApplyDaySchedule={month => {
            const original = selectedDraftSource?.rawText ?? selectedDraftSource?.content ?? ''
            const changed = applyDaySchedule(selectedDraft, original, month)
            if (changed.error) return setNotice({ text: changed.error })
            const feedback = changed.feedback
            if (!feedback) return
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            setRecognitionFeedback(current => [...current, feedback])
            setNotice({ text: '已填入这组日期。可继续编辑，确认后才会加入任务。' })
          }}
          onApplyReplyDeadline={(id, releasedAt) => {
            const changed = applyReplyDeadline(selectedDraft, id, releasedAt)
            if (changed.error) return setNotice({ text: changed.error })
            const feedback = changed.feedback
            if (!feedback) return
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            setRecognitionFeedback(current => [...current, feedback])
            setNotice({ text: '已填入回复截止时间。可继续编辑，确认后才会加入任务。' })
          }}
          onEventTime={(id, endpoint, value) => {
            const changed = updateEventTime(selectedDraft, events, id, endpoint, value)
            if (changed.error) return setNotice({ text: changed.error })
            const feedback = changed.feedback
            if (!feedback) return
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            setRecognitionFeedback(current => [...current, feedback])
          }}
          onClearDependency={(itemId, dependencyId) => {
            const changed = clearReviewDependency(selectedDraft, itemId, dependencyId)
            if (changed.error) return setNotice({ text: changed.error })
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            const feedback = changed.feedback
            if (feedback) setRecognitionFeedback(current => [...current, feedback])
            setNotice({ text: '已解除这条无效关联，草稿中保留了修改记录。' })
          }}
          onUpdate={(itemId, patch) => handleUpdateDraft(selectedDraft.id, itemId, patch)}
          onConfirm={(itemId) => void confirmDrafts([selectedDraft.id], itemId)}
          onReject={(itemId) => {
            handleUpdateDraft(selectedDraft.id, itemId, {}, '已拒绝')
            setNotice({ text: '已拒绝该建议，不会创建任务。', undo: () => handleUpdateDraft(selectedDraft.id, itemId, {}, '待确认') })
          }}
          onConfirmAll={() => void confirmDrafts([selectedDraft.id])}
          projectWillCreate={selectedDraft.recognitionResult
            ? selectedDraft.recognitionResult.projectMatch.decision === 'new_project' && !projects.some(project => project.id === 'project:' + selectedDraft.id + ':suggested')
            : !projects.some((project) => project.sourceIds.includes(selectedDraft.sourceId))}
          projects={projects}
          onProjectChoice={(value) => handleProjectChoice(selectedDraft.id, value)}
          onKeepExplicit={() => handleKeepExplicit(selectedDraft.id)}
          onMoveTask={(taskTempId, milestoneTempId) => handleMoveRecognizedTask(selectedDraft.id, taskTempId, milestoneTempId)}
          onToggleRecognitionEntity={(kind, tempId, selected) => handleToggleRecognitionEntity(selectedDraft.id, kind, tempId, selected)}
          onToggleTaskSelected={(itemId, selected) => handleToggleDraftItemSelection(selectedDraft.id, itemId, selected)}
          onSplitTask={(itemId) => handleSplitDraftItem(selectedDraft.id, itemId)}
          onMergeTask={(sourceItemId, targetItemId) => handleMergeDraftItems(selectedDraft.id, sourceItemId, targetItemId)}
        />
        </PanelLoadBoundary>
      )}
      {selectedTask && (
        <PanelLoadBoundary key={selectedTask.id} label="任务详情" onClose={() => setSelectedTaskId(null)}>
          <TaskDetailPanel
            task={selectedTask}
            stageTitle={stageLabels.get(selectedTask.id)}
            channelsByMaterial={channelsByMaterial}
            sources={sources}
            onClose={() => setSelectedTaskId(null)}
            onComplete={handleComplete}
            onUpdate={handleUpdateTask}
            notificationPermission={notificationPermission}
            onRequestNotificationPermission={handleRequestNotificationPermission}
          />
        </PanelLoadBoundary>
      )}
      {guideOpen && <OnboardingGuide onClose={() => {
        markOnboardingComplete()
        setGuideOpen(false)
      }} />}
    </div>
  )
}

export default App
