import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OnboardingGuide } from './components/OnboardingGuide'
import { PageLoadBoundary, PanelLoadBoundary } from './components/PageLoadBoundary'
import { Sidebar } from './components/Sidebar'
import { DashboardPage } from './pages/DashboardPage'
import { IndexedDbWorkspaceRepository } from './lib/repository'
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  scheduleBrowserNotifications,
  type BrowserNotificationPermission,
} from './lib/notifications'
import { clearWorkspace } from './lib/workspaceClear'
import { replaceAndRead } from './lib/workspaceImport'
import { openWorkspace } from './lib/openWorkspace'
import { withReviewReminders } from './lib/reviewReminders'
import { withReviewDeadlines } from './lib/reviewDeadlines'
import { withMaterialEdits } from './lib/taskEditHistory'
import { syncSharedMaterials } from './lib/sharedMaterials'
import { confirmedMaterialRequirements, type MaterialRequirements } from './lib/materialRequirements'
import { snoozeUntilTomorrow, updateTaskWithHistory } from './lib/taskUpdates'
import { createIntakeResult, type IntakeInput } from './lib/intake'
import { ExtractionServiceError, ProxyDeepSeekExtractionService } from './lib/deepseekExtraction'
import { RECOGNITION_MODEL_NAME } from './recognition/prompt'
import type { ExtractionDetails, ExtractionState } from './lib/extractionNotice'
import { createReviewPersistence } from './lib/reviewPersistence'
import { createReviewWrites } from './lib/reviewWrites'
import { changeReviewArchive } from './recognition/reviewArchive'
import { clearReviewDependency } from './recognition/reviewDependencies'
import { buildManualEntry } from './recognition/manualEntry'
import { buildLocalRecognition } from './recognition/pipeline'
import { planIntakeRecognition } from './lib/intakeRecognition'
import { markOnboardingComplete } from './lib/onboarding'
import { commitDirectSchedule, directScheduleBatches, undoDirectSchedule, type DirectScheduleBatch } from './domain/v2/directScheduleUndo'
import { removedEventIds, setEventRemoved } from './domain/v2/directEventRemoval'
import { currentPreparations, preparationLinks } from './lib/eventPreparation'
import { ScheduleResults } from './components/ScheduleResults'
import { CapturePersistenceService } from './domain/v2/capture'
import { CanonicalWorkspaceRepository } from './domain/v2/repository'
import { createReviewCommitLoader } from './recognition/reviewCommitLoader'
import { pendingEvents, setEventDisposition, reviewDraft, reviewTask, setTaskSelection, toggleReviewMaterial } from './recognition/reviewState'
import { reviewTaskTimePoints } from './recognition/reviewSelection'
import { confirmedContext } from './recognition/confirmedContext'
import {
  createManualMilestone,
  createIntegrationState,
  createWorkspaceData,
  syncTaskMilestone,
  updateDraftItem,
} from './lib/workspace'
import type { CourseBlock, Event, ExtractionDraft, IntegrationState, KnowledgeSettings, MigrationRecord, PageId, Project, RecognitionFeedbackRecord, Source, Task, WorkPackage, WorkspaceData } from './types'

const DraftReviewPanel = lazy(() => import('./components/DraftReviewPanel').then(module => ({ default: module.DraftReviewPanel })))
const IntakePanel = lazy(() => import('./components/IntakePanel').then(module => ({ default: module.IntakePanel })))
const TaskDetailPanel = lazy(() => import('./components/TaskDetailPanel').then(module => ({ default: module.TaskDetailPanel })))

const loadReviewCommit = createReviewCommitLoader()
const enqueue = createReviewWrites(globalThis.window)
const canonicalWorkspaceRepository = new CanonicalWorkspaceRepository()
const workspaceRepository = new IndexedDbWorkspaceRepository(canonicalWorkspaceRepository)
const capturePersistenceService = new CapturePersistenceService(canonicalWorkspaceRepository)
const deepSeekExtractionService = new ProxyDeepSeekExtractionService()

async function loadReviewWorkspace() {
  const view = await workspaceRepository.load()
  if (!view) return view
  const persisted = await canonicalWorkspaceRepository.load()
  const records = new Map(persisted?.extractionDrafts.map(item => [item.id, item]))
  const taskRecords = new Map(persisted?.tasks.map(item => [item.id, item]))
  const tasks = persisted
    ? withReviewReminders(withReviewDeadlines(view.tasks, persisted.timePoints), persisted.reminderRecords)
    : view.tasks
  return {
    ...view,
    ...confirmedContext(persisted),
    removedIds: persisted ? removedEventIds(persisted) : new Set<string>(),
    preparationLinks: persisted ? preparationLinks(persisted) : new Map(),
    scheduleBatches: persisted ? directScheduleBatches(persisted) : [],
    requirementsByMaterial: confirmedMaterialRequirements(persisted),
    channelsByMaterial: new Map(persisted?.materials.flatMap(material =>
      material.submissionChannel ? [[material.id, material.submissionChannel] as const] : [])),
    tasks: withMaterialEdits(tasks, persisted?.historyRecords).map(task => reviewTask(task, taskRecords.get(task.id))),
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

type OpeningState = 'loading' | 'failed' | 'legacy-unreadable' | 'replaced-unreadable'

export function WorkspaceOpening({ state }: { state: OpeningState }) {
  if (state === 'loading') return <main className="page page-loading" role="status">正在恢复本机工作区…</main>
  // A repository can cache a failed open promise. Reload to reconnect from scratch.
  return (
    <main className="page page-load-error" role="alert">
      <div>
        <h1>本机工作区未能打开</h1>
        <p>{state === 'replaced-unreadable'
          ? '本机工作区已替换，暂时无法读取新数据。已暂停修改，请重新加载核对，不要重复导入。'
          : state === 'legacy-unreadable'
          ? '旧版记录无法完整读取，已暂停导入。请勿清除网站数据，请先保留原记录并检查备份。'
          : '已暂停录入和修改。请检查浏览器是否允许本网站使用本机存储，然后重试。'}</p>
        <button type="button" className="primary-button" onClick={() => window.location.reload()}>重新加载工作区</button>
      </div>
    </main>
  )
}

function App() {
  const [persistence] = useState(() => createReviewPersistence(canonicalWorkspaceRepository, view => workspaceRepository.save(view)))
  const [currentPage, setCurrentPage] = useState<PageId>('today')
  const [scheduleBatches, setScheduleBatches] = useState<DirectScheduleBatch[]>([])
  const [receipt, setReceipt] = useState<{ draftId: string; message: string } | null>(null)
  const [calendarDay, setCalendarDay] = useState<string>()
  const [organizing, setOrganizing] = useState(false)
  const [venueChecks, setVenueChecks] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [eventNotes, setEventNotes] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [stageLabels, setStageLabels] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [requirementsByMaterial, setRequirementsByMaterial] = useState<ReadonlyMap<string, MaterialRequirements>>(() => new Map())
  const [channelsByMaterial, setChannelsByMaterial] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [tasks, setTasks] = useState<Task[]>([])
  const [sources, setSources] = useState<Source[]>([])
  const [drafts, setDrafts] = useState<ExtractionDraft[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [courseBlocks, setCourseBlocks] = useState<CourseBlock[]>([])
  const [integrations, setIntegrations] = useState<IntegrationState>(() => createIntegrationState())
  const [knowledgeSettings, setKnowledgeSettings] = useState<KnowledgeSettings>({})
  const [workPackages, setWorkPackages] = useState<WorkPackage[]>([])
  const [events, setEvents] = useState<Event[]>([])
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [links, setLinks] = useState<ReturnType<typeof preparationLinks>>(() => new Map())
  const preparations = useMemo(() => currentPreparations(links, tasks), [links, tasks])
  // Keep every accepted event for provenance and draft disposition, even after removal.
  const activeEvents = useMemo(() => events.filter(event => !removedIds.has(event.id)), [events, removedIds])
  const [migrationLog, setMigrationLog] = useState<MigrationRecord[]>([])
  const [recognitionFeedback, setRecognitionFeedback] = useState<RecognitionFeedbackRecord[]>([])
  const [legacyData, setLegacyData] = useState<Record<string, unknown>>({})
  const [opening, setOpening] = useState<OpeningState | 'ready'>('loading')
  const workspaceReady = opening === 'ready'
  const [storageError, setStorageError] = useState(false)
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; undo?: () => void; removedEvent?: Event; restore?: string[]; selectionError?: boolean } | null>(null)
  const [extractionDetails, setExtractionDetails] = useState<ExtractionDetails | null>(null)
  const smartExtractionStatus: ExtractionState = !extractionDetails ? 'checking' : extractionDetails.configured ? 'connected' : 'unavailable'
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

  const applyWorkspaceView = useCallback((saved: WorkspaceData & { removedIds?: ReadonlySet<string>; preparationLinks?: ReturnType<typeof preparationLinks>; scheduleBatches?: DirectScheduleBatch[]; venueChecks?: ReadonlyMap<string, string>; eventNotes?: ReadonlyMap<string, string>; stageLabels?: ReadonlyMap<string, string>; channelsByMaterial?: ReadonlyMap<string, string>; requirementsByMaterial?: ReadonlyMap<string, MaterialRequirements> }) => {
    persistence.loaded(saved)
    setRemovedIds(saved.removedIds ?? new Set())
    setLinks(saved.preparationLinks ?? new Map())
    setScheduleBatches(saved.scheduleBatches ?? [])
    setVenueChecks(saved.venueChecks ?? new Map())
    setEventNotes(saved.eventNotes ?? new Map())
    setStageLabels(saved.stageLabels ?? new Map())
    setChannelsByMaterial(saved.channelsByMaterial ?? new Map())
    setRequirementsByMaterial(saved.requirementsByMaterial ?? new Map())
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
    if (!workspaceReady) return
    let active = true
    void deepSeekExtractionService.status().then((status) => {
      if (active) setExtractionDetails(status)
    })
    return () => { active = false }
  }, [workspaceReady])

  useEffect(() => {
    if (!workspaceReady || extractionDetails?.configured !== false || intakeOpen) return
    let active = true
    let checking = false
    // A failed request is already saved via local rules. Probe only the status
    // endpoint and never change the disclosed destination of an in-progress paste.
    const canRefresh = () => active && !submitting.current
      && !document.querySelector<HTMLTextAreaElement>('.quick-capture textarea')?.value.trim()
    const refresh = async () => {
      if (checking || !canRefresh()) return
      checking = true
      const status = await deepSeekExtractionService.status()
      checking = false
      if (canRefresh()) setExtractionDetails(current => current === extractionDetails ? status : current)
    }
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [workspaceReady, extractionDetails, intakeOpen])

  useEffect(() => {
    let active = true
    void openWorkspace(loadReviewWorkspace, initial => workspaceRepository.save(initial), () => active)
      .then(saved => {
        if (!active || !saved) return
        applyWorkspaceView(saved)
        setOpening('ready')
      })
      .catch((error: unknown) => {
        if (active) setOpening(error instanceof Error && error.message === 'LEGACY_WORKSPACE_UNREADABLE' ? 'legacy-unreadable' : 'failed')
      })
    return () => { active = false }
  }, [applyWorkspaceView])

  useEffect(() => {
    if (!workspaceReady || storageError) return
    void enqueue(persistEdits).catch(() => setStorageError(true))
  }, [persistEdits, storageError, workspaceReady])

  useEffect(() => {
    if (!workspaceReady) return
    const openIntake = (event: KeyboardEvent) => {
      if (
        !submitting.current && event.key.toLowerCase() === 'n' &&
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
  }, [workspaceReady])

  useEffect(() => {
    if (!workspaceReady || notificationPermission !== 'granted') return
    return scheduleBrowserNotifications(tasks, deliveredNotifications.current, () => {
      setNotice({ text: '浏览器通知发送失败，请检查网站通知权限。' })
    })
  }, [notificationPermission, tasks, workspaceReady])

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
    const plan = snoozeUntilTomorrow(task, new Date())
    handleUpdateTask(taskId, plan.patch)
    setNotice({
      text: '已稍后到明天 09:00，届时会重新参与首页排序。',
      undo: () => {
        const undoAt = new Date().toISOString()
        setTasks(current => current.map(candidate => plan.undo(candidate, undoAt)))
      },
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
    setTasks(current => syncSharedMaterials(current, task, nextTask))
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

  const finishCapture = async (draftId: string, reviewOnly: boolean, message: string) => {
    const captured = await loadReviewWorkspace()
    const draft = captured?.drafts.find(row => row.id === draftId)
    if (!captured || !draft) throw new Error('CAPTURE_READBACK_FAILED')
    if (reviewOnly) {
      applyWorkspaceView(captured)
      openDraftReview(draftId, message || '已保存原文，可以按需调整。')
      return
    }
    // Only the explicit one-click action for this new capture grants permission.
    // Never process older drafts on load, navigation, retry or autosave.
    let note = message
    try {
      const [{ directSchedulePlan }, snapshot] = await Promise.all([
        import('./recognition/directSchedulePlan'), canonicalWorkspaceRepository.load(),
      ])
      if (!snapshot) throw new Error('WORKSPACE_V8_NOT_INITIALIZED')
      const { plan, reason } = directSchedulePlan(snapshot, draft, captured.events, captured.recognitionFeedback)
      if (plan) {
        await commitDirectSchedule(canonicalWorkspaceRepository, plan, snapshot)
        const previous = new Set(captured.tasks.filter(t => t.status !== '已完成').map(t => t.title))
        const previousEvents = new Set(captured.events.filter(event => !captured.removedIds.has(event.id)).map(event => event.title))
        if (plan.create.tasks.some(t => previous.has(t.title)) || plan.create.events.some(e => previousEvents.has(e.title))) {
          note += '发现同名安排，这次已单独添加，原安排不变。'
        }
      } else note += reason || '没有找到能直接添加的安排。'
    } catch {
      note += '未能自动添加，原文和识别结果已保留。'
    }
    const saved = await loadReviewWorkspace()
    if (!saved) throw new Error('SCHEDULE_READBACK_FAILED')
    applyWorkspaceView(saved)
    setNotice(null)
    setSelectedDraftId(null)
    setIntakeOpen(false)
    setReceipt({ draftId, message: note })
    setCurrentPage('today')
  }

  const changeEvent = async (event: Event, removed: boolean) => {
    if (submitting.current || storageError) return
    submitting.current = true
    setConfirming(true)
    try {
      const saved = await enqueue(async () => {
        await persistEdits()
        return setEventRemoved(canonicalWorkspaceRepository, event.id, removed, event.updatedAt)
      })
      const target = saved.events.find(item => item.id === event.id)
      const removedNow = removedEventIds(saved)
      if (!target || removedNow.has(event.id) !== removed) throw new Error('EVENT_CHANGED')
      const updated = { ...event, updatedAt: target.updatedAt }
      setEvents(current => current.map(item => item.id === event.id ? updated : item))
      setRemovedIds(removedNow)
      setLinks(preparationLinks(saved))
      setScheduleBatches(directScheduleBatches(saved))
      setNotice(removed
        ? { text: '已删除这场活动，其他安排和准备事项已保留。', removedEvent: updated }
        : { text: '活动已恢复到原来的日期。' })
    } catch (error) {
      setNotice({ text: error instanceof Error && error.message === 'EVENT_CHANGED'
        ? '这场活动已发生变化，请刷新后查看。'
        : '无法核实活动状态，请刷新后查看。' })
    } finally {
      submitting.current = false
      setConfirming(false)
    }
  }

  const openCalendar = (day: string) => {
    setCalendarDay(day)
    setCurrentPage('calendar')
  }
  const removeEvent = (event: Event) => void changeEvent(event, true)

  const completeDatedGroup = async (draft: ExtractionDraft, source: string, month: string) => {
    if (submitting.current || receipt?.draftId !== draft.id || !drafts.includes(draft)) return
    submitting.current = true
    setConfirming(true)
    let committed = false
    try {
      const { completeDay } = await import('./recognition/completeDay')
      await enqueue(persistEdits)
      await enqueue(() => completeDay(canonicalWorkspaceRepository, draft, source, month))
      committed = true
      const saved = await loadReviewWorkspace()
      if (!saved || !saved.scheduleBatches.some(row => row.draftId === draft.id)) throw new Error('SCHEDULE_READBACK_FAILED')
      applyWorkspaceView(saved)
      setNotice(null)
      setReceipt({ draftId: draft.id, message: '已按你选择的年月补全时间。' })
    } catch {
      setNotice({ text: committed ? '日程已提交，刷新后可查看，请勿重复添加。' : '无法一起添加，请打开待核对事项检查日期和关联。' })
    } finally {
      submitting.current = false
      setConfirming(false)
    }
  }

  const undoBatch = async (draftId: string) => {
    if (submitting.current) return
    submitting.current = true
    setConfirming(true)
    try {
      await enqueue(persistEdits)
      await enqueue(() => undoDirectSchedule(canonicalWorkspaceRepository, draftId))
      const saved = await loadReviewWorkspace()
      if (!saved) throw new Error('SCHEDULE_READBACK_FAILED')
      applyWorkspaceView(saved)
      setReceipt(null)
      setNotice({ text: '已撤销这次添加，原文和建议仍在待确认中。' })
    } catch (error) {
      setNotice({ text: error instanceof Error && error.message === 'DIRECT_SCHEDULE_CHANGED'
        ? '这批安排已修改或被其他事项引用，已保留你的更改。'
        : '无法核实撤销结果，请刷新后查看。' })
    } finally {
      submitting.current = false
      setConfirming(false)
    }
  }

  const organize = async (input: IntakeInput, reviewOnly: boolean) => {
    const localResult = createIntakeResult(input)
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const localRecognition = input.manualSuggestion
      ? buildManualEntry(input.manualSuggestion, input.content, timezone)
      : buildLocalRecognition({
          sourceType: input.sourceType,
          sourceTitle: input.sourceTitle ?? input.fileName ?? localResult.source.title,
          content: input.content,
          referenceTime: input.now ?? new Date(),
          timezone, projects,
          // An intentional new batch can have the same title as an earlier notice.
          // Keep in-notice conflicts and show cross-batch matches in the receipt.
          tasks: reviewOnly ? tasks : [],
        })
    const plan = planIntakeRecognition(input, smartExtractionStatus, localRecognition,
      () => deepSeekExtractionService.recognize(input))
    const captureRequest = {
      operationId: crypto.randomUUID(),
      sourceType: input.sourceType,
      title: input.sourceTitle ?? input.fileName ?? localResult.source.title,
      rawText: input.content,
      ...plan.metadata,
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
    const handle = await enqueue(() => capturePersistenceService.beginCapture(captureRequest))
    let draftId = handle.draftId
    let message = ''
    try {
      const result = await capturePersistenceService.recognize(handle, plan.execute)
      if (plan.metadata.provider === 'deepseek' && result.modelName === RECOGNITION_MODEL_NAME && extractionDetails?.configured) {
        const verified = { ...extractionDetails, verified: true, remaining: undefined }
        setExtractionDetails(verified)
        if (extractionDetails.extractionOnly) {
          void deepSeekExtractionService.status().then(status => {
            setExtractionDetails(current => current === verified ? { ...status, verified: status.configured } : current)
          })
        }
      }
    } catch (error) {
      if (plan.metadata.provider !== 'deepseek') throw error
      const reason = error instanceof ExtractionServiceError ? error.message : '云端整理暂不可用。'
      setExtractionDetails({ configured: false, extractionOnly: extractionDetails?.extractionOnly, message: reason })
      const retry = await capturePersistenceService.beginRetry(handle.sourceId, {
        provider: 'local-rules', modelName: 'local-rules', promptVersion: localRecognition.promptVersion,
        pipelineVersion: 'source-before-ai-local-fallback-v1',
      })
      await capturePersistenceService.recognize(retry, async () => localRecognition)
      draftId = retry.draftId
      message = reason + '已用本机规则整理。'
    }
    // A save failure after successful recognition must never trigger a second model call or batch.
    await enqueue(() => finishCapture(draftId, reviewOnly, message))
  }

  const handleIntakeInput = async (input: IntakeInput, reviewOnly = false) => {
    if (submitting.current || storageError) throw new Error('CAPTURE_UNAVAILABLE')
    submitting.current = true
    setOrganizing(true)
    setNotice(null)
    try {
      await organize({ ...input, now: input.now ?? new Date() }, reviewOnly)
    } catch (error) {
      const saved = await loadReviewWorkspace().catch(() => null)
      if (saved) applyWorkspaceView(saved)
      else setStorageError(true)
      throw error
    } finally {
      submitting.current = false
      setOrganizing(false)
    }
  }

  const handleQuickCapture = async (content: string, reviewOnly = false) => {
    await handleIntakeInput({ sourceType: 'text', content }, reviewOnly)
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

  useEffect(() => {
    if (currentPage === 'inbox' || selectedDraftId) void loadReviewCommit()
  }, [currentPage, selectedDraftId])

  const handleToggleDraftItemSelection = (draftId: string, itemId: string, selected: boolean) => {
    setNotice(current => current?.selectionError ? null : current)
    setDrafts(current => current.map(draft => draft.id === draftId ? setTaskSelection(draft, itemId, selected) : draft))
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
        const actions = await loadReviewCommit()
        if (!actions) {
          error = '暂时无法加载确认功能，草稿已保留。请检查网络后重试，仍有问题时请刷新页面。'
          break
        }
        const review = actions.reviewPlanInput(draft, events, itemId, recognitionFeedback)
        const selection = review.selection
        if (!selection || (!selection.taskTempIds.length && !selection.eventTempIds.length)) {
          selectionError = true
          error = review.error || '请先选择任务或活动。'
          break
        }
        const canonical = await canonicalWorkspaceRepository.load()
        if (!canonical) throw new Error('WORKSPACE_V8_NOT_INITIALIZED')
        const plan = actions.buildReviewPlan(canonical, id, selection)
        const committed = await actions.commitDomainPlan(canonicalWorkspaceRepository, plan)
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
          setReceipt(current => current && ids.includes(current.draftId) ? null : current)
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
    const imported = await enqueue(() => replaceAndRead(
      () => workspaceRepository.importAndReplace(serialized), loadReviewWorkspace, () => setOpening('replaced-unreadable'),
    ))
    applyWorkspaceView(imported)
    setReceipt(null)
    setStorageError(false)
    setNotice({ text: '已导入 JSON 备份。' })
  }

  const handleExportWorkspace = async () => enqueue(() => workspaceRepository.exportCurrentJson())

  const handleClearWorkspace = async () => {
    const blank = await enqueue(() => clearWorkspace(workspaceRepository))
    applyWorkspaceView(blank)
    setReceipt(null)
    setStorageError(false)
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
            events={activeEvents} preparations={preparations} busy={confirming || organizing}
            onCalendar={openCalendar} onRemoveEvent={removeEvent}
            stageLabels={stageLabels}
            channelsByMaterial={channelsByMaterial}
            tasks={tasks}
            projects={projects}
            pendingReviewCount={pendingReviewCount}
            onQuickCapture={handleQuickCapture}
            organizing={organizing}
            existingSources={sources}
            onOpenGuide={() => { if (!organizing) setGuideOpen(true) }}
            results={<ScheduleResults
              batches={scheduleBatches} receipt={receipt} tasks={tasks} events={events} drafts={drafts}
              activeEvents={activeEvents} preparations={preparations} onRemoveEvent={removeEvent}
              sources={sources} feedback={recognitionFeedback} courses={courseBlocks}
              onOpenTask={task => setSelectedTaskId(task.id)}
              onReview={setSelectedDraftId} onUndo={id => void undoBatch(id)} busy={confirming || organizing}
              onCompleteDay={completeDatedGroup}
              onCalendar={openCalendar}
            />}
            onOpenIntake={() => { if (!submitting.current) setIntakeOpen(true) }}
            onOpenTask={(task) => setSelectedTaskId(task.id)}
            onCompleteTask={handleComplete}
            onStartTask={handleStart}
            onSnoozeTask={handleSnooze}
            onTogglePinTask={handleTogglePin}
            onShowTasks={() => setCurrentPage('tasks')}
            onShowInbox={() => setCurrentPage('inbox')}
            smartExtractionStatus={smartExtractionStatus}
            extractionDetails={extractionDetails}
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
            channelsByMaterial={channelsByMaterial}
            tasks={tasks}
            projects={projects}
            onOpenTask={(task) => setSelectedTaskId(task.id)}
            onCompleteTask={handleComplete}
          />
        )
      case 'calendar':
        return (
          <CalendarPage
            initialDay={calendarDay}
            venueChecks={venueChecks}
            eventNotes={eventNotes}
            stageLabels={stageLabels}
            channelsByMaterial={channelsByMaterial}
            tasks={tasks}
            events={activeEvents}
            preparations={preparations} busy={confirming || organizing}
            removedEvents={events.filter(event => removedIds.has(event.id))}
            onRemoveEvent={removeEvent} onRestoreEvent={event => void changeEvent(event, false)}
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
          events={activeEvents}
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
            setRequirementsByMaterial(new Map())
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

  if (opening !== 'ready') return <WorkspaceOpening state={opening} />

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <Sidebar
        currentPage={currentPage}
        pendingReviewCount={pendingReviewCount}
        onNavigate={page => { setCalendarDay(undefined); setCurrentPage(page) }}
        onOpenIntake={() => { if (!submitting.current) setIntakeOpen(true) }}
        onOpenGuide={() => setGuideOpen(true)}
      />
      <div id="main-content" className="content-shell" tabIndex={-1}>
        <PageLoadBoundary key={currentPage} onRetry={() => window.location.reload()}>
          <Suspense fallback={<main className="page page-loading" role="status">正在打开页面…</main>}>
            {renderPage()}
          </Suspense>
        </PageLoadBoundary>
      </div>

      {storageError && <div className="workspace-status error" role="alert">本机数据库暂不可用；本次更改可能无法在刷新后保留。</div>}
      {notice && !selectedDraft && <div className="app-toast" role="status"><span>{notice.text}</span>{notice.restore && <button type="button" onClick={() => void handleArchiveDrafts(notice.restore ?? [], false)}>撤销</button>}{notice.removedEvent && <button type="button" disabled={confirming || organizing} onClick={() => { if (notice.removedEvent) void changeEvent(notice.removedEvent, false) }}>撤销</button>}{notice.undo && <button type="button" onClick={() => { notice.undo?.(); setNotice(null) }}>撤销</button>}<button type="button" onClick={() => setNotice(null)} aria-label="关闭提示">×</button></div>}

      {intakeOpen && (
        <PanelLoadBoundary label="录入面板" onClose={() => setIntakeOpen(false)}>
          <IntakePanel
            onClose={() => { if (!submitting.current) setIntakeOpen(false) }}
            onSubmitIntake={handleIntakeInput}
            smartExtractionStatus={smartExtractionStatus}
            extractionDetails={extractionDetails}
          />
        </PanelLoadBoundary>
      )}
      {selectedDraft && (
        <PanelLoadBoundary key={selectedDraft.id} label="确认面板" onClose={() => { if (!submitting.current) setSelectedDraftId(null) }}>
        <DraftReviewPanel
          draft={selectedDraft}
          savedEvents={events}
          savedTasks={tasks}
          feedback={recognitionFeedback}
          onEventDecision={(eventId, decision) => handleEventDisposition(selectedDraft.id, eventId, decision)}
          confirming={confirming}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          source={selectedDraftSource}
          onArchive={() => void handleArchiveDrafts([selectedDraft.id])}
          onClose={() => { if (!submitting.current) setSelectedDraftId(null) }}
          onApplyDaySchedule={changed => {
            if (changed.error) return setNotice({ text: changed.error })
            const feedback = changed.feedback
            if (!feedback) return
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            setRecognitionFeedback(current => [...current, feedback])
            setNotice({ text: '已填入这组日期。可继续编辑，确认后才会加入任务。' })
          }}
          onApplyReplyDeadline={changed => {
            if (changed.error) return setNotice({ text: changed.error })
            const feedback = changed.feedback
            if (!feedback) return
            setDrafts(current => current.map(draft => draft.id === selectedDraft.id ? changed.draft : draft))
            setRecognitionFeedback(current => [...current, feedback])
            setNotice({ text: '已填入回复截止时间。可继续编辑，确认后才会加入任务。' })
          }}
          onEventTime={changed => {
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
          onEditItem={(edit, feedback) => {
            const draftId = selectedDraft.id
            setDrafts(current => current.map(candidate => candidate.id === draftId ? edit(candidate) : candidate))
            if (feedback) setRecognitionFeedback(current => [...current, {
              id: `feedback-${Date.now()}-${current.length}`, draftId, ...feedback, createdAt: new Date().toISOString(),
            }])
          }}
          onItemNotice={setNotice}
          onConfirm={(itemId) => void confirmDrafts([selectedDraft.id], itemId)}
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
        />
        </PanelLoadBoundary>
      )}
      {selectedTask && (
        <PanelLoadBoundary key={selectedTask.id} label="任务详情" onClose={() => setSelectedTaskId(null)}>
          <TaskDetailPanel
            task={selectedTask}
            stageTitle={stageLabels.get(selectedTask.id)}
            channelsByMaterial={channelsByMaterial}
            requirementsByMaterial={requirementsByMaterial}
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
