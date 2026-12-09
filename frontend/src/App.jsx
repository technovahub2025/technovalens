import { workspaceFailureMessage } from "./workspace.js";
import { api, apiFetch } from "./api.js";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, BarChart3, Bot, ChevronDown, CircleHelp, CloudUpload,
  FileSpreadsheet, FileText, Files, LayoutDashboard,
  MessageSquareText, LogOut, Send, Settings,
  Sparkles, Trash2, TrendingUp, Users, X
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer,
  Tooltip, XAxis, YAxis
} from "recharts";
import AnalyticsReports from "./AnalyticsReports.jsx";
import BrandLogo from "./BrandLogo.jsx";
import brandEye from "./assets/technovalens-eye.png";
import { loadConversation, initialPage } from './conversation-client.js';
import { validateFileMetadata, validateUpload, fileDimensions } from "./api-contracts.js";
import {useDashboard,useLocalGreeting} from './useDashboard.jsx';
import ChatMarkdown from './ChatMarkdown.jsx';

// =====================================================
// API CONFIGURATION
// =====================================================

// Production: VITE_API_URL=https://your-render-service.onrender.com
// Development: Uses Vite's /api proxy.

const MAX_UPLOAD_SIZE = 50 * 1024 * 1024;

// =====================================================
// SAFE ERROR HANDLING
// =====================================================

function apiErrorMessage(error, fallback = "The request could not be completed.") {
  const workspaceMessage = workspaceFailureMessage(error);
  if (workspaceMessage) return workspaceMessage;
  const response = error?.response;
  const status = error?.apiStatus || response?.status;

  const candidates = [
    response?.data?.error,
    response?.data?.message,
    error?.data?.error,
    error?.message
  ];

  let message = null;

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      message = candidate;
      break;
    }

    if (candidate && typeof candidate === "object") {
      if (typeof candidate.message === "string" && candidate.message.trim()) {
        message = candidate.message;
        break;
      }

      if (typeof candidate.error === "string" && candidate.error.trim()) {
        message = candidate.error;
        break;
      }
    }
  }

  if (status === 408 || status === 504) {
    return message || "The AI took too long to answer. Try again or ask a more focused question.";
  }

  if (status === 429) {
    if(response?.data?.code==='PARSER_BUSY')return message||'Spreadsheet processing is busy. Please retry shortly.';
    return message || "Gemini is rate-limited. Please wait a moment and try again.";
  }

  if (status === 503) {
    return message || "Gemini is temporarily unavailable. Please try again shortly.";
  }

  if ([400, 404, 422].includes(status)) {
    return message || "The backend rejected this request. Check the API route and request details.";
  }

  if (status === 403) {
    return message || "Access is forbidden for this request.";
  }

  if (status === 502) {
    return message || "The AI is temporarily unavailable. Please try again shortly.";
  }

  if (status === 401) return message || "The AI provider rejected the request.";

  if (status >= 500) {
    return message || "The service could not complete this request. Please try again shortly.";
  }

  if (
    !response &&
    (
      error?.message === "Network Error" ||
      error instanceof TypeError ||
      error?.name === "AbortError"
    )
  ) {
    return "Cannot reach the TECHNOVALENS backend. Check your Render service and API URL.";
  }

  return message || fallback;
}

// Ensure anything displayed inside React is safe text.
function safeText(value, fallback = "") {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (value && typeof value === "object") {
    if (typeof value.message === "string") return value.message;
    if (typeof value.error === "string") return value.error;
  }

  return fallback;
}

// =====================================================
// NAVIGATION
// =====================================================

const nav = [
  ["Dashboard", LayoutDashboard],
  ["My Documents", Files],
  ["AI Assistant", MessageSquareText],
  ["Reports", Activity]
];

// =====================================================
// MAIN APP
// =====================================================

export default function App({authUser,onLogout,onManageRecovery}) {
  const storageKey=name=>'technovalens.account.'+authUser.id+'.'+name;
  const [active, setActive] = useState(()=>initialPage(window.location));
  useEffect(()=>{
    const routes={'Dashboard':'dashboard','My Documents':'files','AI Assistant':'chat','Reports':'reports'};
    if(routes[active])window.history.replaceState(null,'',`${window.location.pathname}${window.location.search}#${routes[active]}`);
  },[active]);
  useEffect(()=>{const navigate=()=>{
    const page=initialPage(window.location);
    if(page==='Reports'&&/^#\/?analytics\/?$/i.test(window.location.hash))window.history.replaceState(null,'',`${window.location.pathname}${window.location.search}#reports`);
    setActive(page);
  };window.addEventListener('hashchange',navigate);return()=>window.removeEventListener('hashchange',navigate);},[]);

  const [file, setFile] = useState(null);
  const [fileInfo, setFileInfo] = useState(null);
  const [chatWorksheets,setChatWorksheets]=useState(()=>{try{const stored=JSON.parse(localStorage.getItem(storageKey('chatWorksheets'))||'{}');return stored&&typeof stored==='object'&&!Array.isArray(stored)?stored:{};}catch{return {};}});
  const savedSheet=fileInfo&&Object.prototype.hasOwnProperty.call(chatWorksheets,fileInfo.fileId)?chatWorksheets[fileInfo.fileId]:fileInfo?.sheetName;
  const selectedSheet=fileInfo?.kind==='spreadsheet'&&fileInfo.sheetNames?.includes(savedSheet)?savedSheet:null;
  function selectChatWorksheet(name){
    setChatWorksheets(previous=>{const next={...previous,[fileInfo.fileId]:name||null};try{localStorage.setItem(storageKey('chatWorksheets'),JSON.stringify(next));}catch{}return next;});
  }
  const [preview, setPreview] = useState([]);

  const [question, setQuestion] = useState("");

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "Hi! Ask me a question or upload a spreadsheet or PDF to analyse."
    }
  ]);

  const [documents, setDocuments] = useState([]);
  const [activityDays,setActivityDays]=useState(7);
  const [dashboardRevision,setDashboardRevision]=useState(0);
  const dashboard=useDashboard(activityDays,dashboardRevision,active==='Dashboard');
  const greeting=useLocalGreeting();
  const [selectedWorkbookId, setSelectedWorkbookId] = useState(() => {
    try { return localStorage.getItem(storageKey('selectedWorkbookId')) || ""; } catch { return ""; }
  });
  const [conversations, setConversations] = useState([]);

  const [currentConversationId, setCurrentConversationId] = useState(null);
  const [isGeneralChat, setIsGeneralChat] = useState(false);

  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [busy, setBusy] = useState(false);

  const [progress, setProgress] = useState(0);
  const [processStage, setProcessStage] = useState("");

  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState("");

  const inputRef = useRef(null);
  const busyRef = useRef(false);
  const uploadControllerRef = useRef(null);
  const chatControllerRef = useRef(null);
  const openSequenceRef = useRef(0);

  const columns = useMemo(
    () => preview.length && preview[0] && typeof preview[0] === "object"
      ? Object.keys(preview[0])
      : [],
    [preview]
  );

  // =====================================================
  // LOAD SAVED FILES AND CONVERSATIONS
  // =====================================================

  async function refreshPersistentLists() {
    const [filesResponse, chatsResponse] = await Promise.all([
      api.get(`/files`),
      api.get(`/conversations`)
    ]);

    const files = Array.isArray(filesResponse.data)
      ? filesResponse.data
      : [];

    const chats = Array.isArray(chatsResponse.data)
      ? chatsResponse.data
      : [];

    files.forEach(validateFileMetadata);
    setDocuments(files);
    setConversations(chats);
    setDashboardRevision(value=>value+1);

    return { files, chats };
  }

  // =====================================================
  // RESTORE CONVERSATION
  // =====================================================

  async function restoreConversation(conversation, options = {}) {
    if (!conversation?.id) return;
    if(uploadControllerRef.current){setNotice('Finish or cancel the upload before switching conversations.');return;}

    const sequence = ++openSequenceRef.current;
    chatControllerRef.current?.abort();
    busyRef.current=false;setBusy(false);setProcessStage('');
    setCurrentConversationId(null);setIsGeneralChat(false);setFileInfo(null);setPreview([]);setMessages([]);setFile(null);setQuestion('');
    setLoadingConversation(true);
    setNotice("");
    setActive(options.active || 'AI Assistant');

    try {
      const {chat,document,recoveryMessage}=await loadConversation(api,conversation.id);

      if (sequence !== openSequenceRef.current) return;

      setCurrentConversationId(chat.id);
      setIsGeneralChat(chat.fileId === null);
      setFileInfo(document);
      setFile(null);
      setPreview(Array.isArray(document?.preview) ? document.preview : []);
      if(recoveryMessage)setNotice(recoveryMessage);

      const restoredMessages = Array.isArray(chat.messages)
        ? chat.messages.map(message => ({
            ...message,
            text: safeText(message.text, "")
          }))
        : [];

      setMessages(restoredMessages);

      setActive(options.active || "AI Assistant");

      try {
        localStorage.setItem(
          storageKey('activeConversationId'),
          chat.id
        );
      } catch {
        // Browser storage may be disabled.
      }

    } catch (error) {
      if (sequence === openSequenceRef.current) {
        setNotice(
          apiErrorMessage(error, "Could not restore this conversation.")
        );
      }
    } finally {
      if (sequence === openSequenceRef.current) {
        setLoadingConversation(false);
      }
    }
  }

  // =====================================================
  // OPEN DOCUMENT
  // =====================================================

  async function openDocument(document) {
    try {
      let chat = conversations.find(
        item => item.fileId === document.fileId
      );

      if (!chat) {
        const created = await api.post(`/conversations`, {
          fileId: document.fileId,
          title: document.fileName
        });

        chat = created.data;

        await refreshPersistentLists();
      }

      await restoreConversation(chat, {
        active: "My Documents"
      });

    } catch (error) {
      setNotice(
        apiErrorMessage(error, "Could not open this document.")
      );
    }
  }

  // =====================================================
  // INITIAL WORKSPACE LOADING
  // =====================================================

  useEffect(() => {
    let cancelled = false;

    async function initializeWorkspace() {
      try {
        const [filesResponse, chatsResponse] = await Promise.all([
          api.get(`/files`),
          api.get(`/conversations`)
        ]);

        if (cancelled) return;

        const files = Array.isArray(filesResponse.data)
          ? filesResponse.data
          : [];

        const chats = Array.isArray(chatsResponse.data)
          ? chatsResponse.data
          : [];

        setDocuments(files);
        setConversations(chats);

        let selectedId = null;

        try {
          selectedId = localStorage.getItem(
            storageKey('activeConversationId')
          );
        } catch {
          // Browser storage may be disabled.
        }

        if(selectedId)await restoreConversation({id:selectedId},{active:initialPage(window.location)});

      } catch (error) {
        if (!cancelled) {
          setNotice(
            apiErrorMessage(
              error,
              "Could not load saved documents and conversations."
            )
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingWorkspace(false);
        }
      }
    }

    initializeWorkspace();

    return () => {
      cancelled = true;
      chatControllerRef.current?.abort();
      uploadControllerRef.current?.abort();
      openSequenceRef.current++;
    };
  }, []);

  // =====================================================
  // FILE UPLOAD
  // =====================================================

  async function uploadExcel(selected) {
    if (!selected || busyRef.current) return;

    const extension = selected.name.split(".").pop().toLowerCase();

    if (!["pdf", "xlsx", "csv"].includes(extension)) {
      setNotice("Choose a PDF, XLSX or CSV file.");
      return;
    }

    if (selected.size > MAX_UPLOAD_SIZE) {
      setNotice("File exceeds the 50 MB upload limit. Choose a smaller PDF, XLSX or CSV file.");
      return;
    }

    busyRef.current = true;

    setBusy(true);
    setProgress(0);
    setProcessStage("Uploading file");
    setNotice("");

    const body = new FormData();
    body.append("file", selected);
    const job=crypto.randomUUID();
    const uploadController=new AbortController();uploadController.jobId=job;uploadControllerRef.current=uploadController;
    let progressPoll,progressActive=true;

    try {
      if(extension!=='pdf')progressPoll=setInterval(async()=>{
        if(!progressActive)return;
        try{
          const {data}=await api.get(`/files/upload-status/${job}`,{signal:uploadController.signal});
          if(!progressActive)return;
          const index=data.worksheetIndex||0,count=data.worksheetCount||0;
          if(data.stage==='worksheets-discovered')setProcessStage(`Discovered ${count} worksheets`);
          if(data.stage==='worksheet-processing'||data.stage==='worksheet-parsed'||data.stage==='worksheet-loading')setProcessStage(`Processing worksheet ${index} of ${count}`);
          if(data.stage==='worksheet-storage')setProcessStage(`Saving worksheet ${index} of ${count}`);
          if(data.stage==='worksheet-analysis'||data.stage==='worksheet-analyzed')setProcessStage(`Analyzing worksheet ${index} of ${count}`);
          if(data.stage==='finalizing')setProcessStage('Saving analysis');
        }catch{/* Progress can begin after the multipart body reaches the backend. */}
      },500);
      const { data } = await api.post(
        `/files/upload`,
        body,
        {
          params:{job},signal:uploadController.signal,
          timeout:0, // The bounded backend worker deadline owns processing timeouts.
          onUploadProgress: event => {
            const percent = event.total
              ? Math.round(event.loaded * 100 / event.total)
              : 0;

            setProgress(percent);

            if (percent >= 100) {
              setProcessStage(extension==='pdf'?"Extracting text":"Discovering worksheets");
            }
          }
        }
      );

      validateUpload(data);
      setFileInfo(data);
      setFile(selected);
      if (data.kind === "spreadsheet") {
        setSelectedWorkbookId(data.fileId);
        try { localStorage.setItem(storageKey('selectedWorkbookId'), data.fileId); } catch { /* Storage may be disabled. */ }
      }

      setPreview(
        Array.isArray(data.preview) ? data.preview : []
      );

      setCurrentConversationId(data.conversationId);
      setIsGeneralChat(false);

      setMessages([
        {
          role: "assistant",
          text: `Hi! Ask me questions about ${safeText(data.fileName, "your file")}.`
        }
      ]);

      try {
        localStorage.setItem(
          storageKey('activeConversationId'),
          data.conversationId
        );
      } catch {
        // Browser storage may be disabled.
      }

      await refreshPersistentLists();

      setActive("My Documents");

      setNotice(
        [
          `Successfully uploaded ${selected.name}`,
          data.extractionWarning
        ]
          .filter(Boolean)
          .map(value => safeText(value))
          .join(" ")
      );

      setProcessStage("Completed");

    } catch (error) {
      setNotice(
        error.code==='ERR_CANCELED'?'Upload cancelled.':apiErrorMessage(
          error,
          "Upload failed. Check the backend connection."
        )
      );

      setProcessStage("");

    } finally {
      progressActive=false;clearInterval(progressPoll);uploadController.abort();uploadControllerRef.current=null;
      busyRef.current = false;
      setBusy(false);
    }
  }

  // =====================================================
  // REMOVE FILE
  // =====================================================

  async function removeFile() {
    if (fileInfo?.fileId) {
      try {
        await api.delete(
          `/files/${fileInfo.fileId}`
        );
      } catch (error) {
        setNotice(
          apiErrorMessage(error, "Could not remove the uploaded file.")
        );
        return;
      }
    }

    setFileInfo(null);
    setFile(null);
    setPreview([]);
    setCurrentConversationId(null);

    setMessages([
      {
        role: "assistant",
        text: "Upload a PDF or spreadsheet and ask me questions about its content."
      }
    ]);

    try {
      localStorage.removeItem(
        storageKey('activeConversationId')
      );
    } catch {
      // Browser storage may be disabled.
    }

    await refreshPersistentLists().catch(() => {});

    setNotice("Uploaded file removed.");
  }

  // =====================================================
  // AI QUESTION AND ANSWER
  // =====================================================

  function startGeneralChat() {
    ++openSequenceRef.current;
    chatControllerRef.current?.abort();
    busyRef.current = false;
    setBusy(false);
    setFile(null);
    setFileInfo(null);
    setPreview([]);
    setCurrentConversationId(null);
    setIsGeneralChat(true);
    setMessages([]);
    setQuestion('');
    setNotice('');
    setProcessStage('');
    try { localStorage.removeItem(storageKey('activeConversationId')); } catch { /* Browser storage is optional. */ }
  }

  async function askQuestion(e, retryRequest = null) {
    e?.preventDefault();

    if (busyRef.current || loadingConversation) return;

    const q = (
      retryRequest?.question || question
    ).trim();

    const requestFileId = retryRequest ? (retryRequest.fileId ?? null) : (fileInfo?.fileId ?? null);
    if (!q) return;
    if (requestFileId !== (fileInfo?.fileId ?? null) || (currentConversationId && !fileInfo && !isGeneralChat)) {
      setNotice('Reopen the original conversation before asking this question.');
      return;
    }
    let requestConversationId = currentConversationId;
    const requestSequence = openSequenceRef.current;
    const requestSelectedSheet=retryRequest?(retryRequest.selectedSheet??null):selectedSheet;
    let requestQuestionId=retryRequest?(retryRequest.questionId||undefined):crypto.randomUUID();
    const controller=new AbortController();chatControllerRef.current=controller;
    const stillSelected=()=>openSequenceRef.current===requestSequence&&!controller.signal.aborted;

    if (!retryRequest) {
      setMessages(current => [
        ...current,
        { role: "user", text: q }
      ]);
    }

    busyRef.current = true;

    setQuestion("");
    setBusy(true);
    setProcessStage("Preparing an answer");
    setActive("AI Assistant");

    try {
      if (!requestConversationId) {
        if (requestFileId) throw new Error("Reopen this document from Your files to continue its conversation.");
        const { data } = await api.post('/conversations', { fileId: null }, { signal: controller.signal });
        if (!stillSelected()) return;
        requestConversationId = data.id;
        setCurrentConversationId(data.id);
        setIsGeneralChat(true);
        try { localStorage.setItem(storageKey('activeConversationId'), data.id); } catch { /* Browser storage is optional. */ }
      }

      if (!retryRequest||requestQuestionId) {
        const savedQuestion=await api.post(
          `/conversations/${requestConversationId}/messages`,
          {
            role: "user",
            text: q,fileId:requestFileId,clientRequestId:requestQuestionId,selectedSheet:requestSelectedSheet
          },{signal:controller.signal}
        );
        requestQuestionId=savedQuestion.data.id;
        setDashboardRevision(value=>value+1);
      }

      let answer = "";
      let answerSource = "gemini";
      let answerCached = false;
      let answerRetryable = false;
      let answerQueryContext = null;
      let supportingDetails = "";
      let useJsonFallback = false;

      // -----------------------------------------------
      // PROGRESS STREAM
      // -----------------------------------------------

      try {
        const response = await apiFetch(
          `/ai/ask/progress`,
          {
            method: "POST",
            signal:controller.signal,
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream"
            },
            body: JSON.stringify({
              fileId: requestFileId,
              conversationId:requestConversationId,
              questionId:requestQuestionId,
              selectedSheet:requestSelectedSheet,
              question: q
            })
          }
        );

        if (!response.ok) {
          if (response.status === 405 || (response.status === 404 && !response.headers.get('content-type')?.includes('application/json'))) {
            useJsonFallback = true;
          } else {
            const data = await response.json().catch(() => ({}));

            const error = new Error(
              apiErrorMessage(
                {
                  apiStatus: response.status,
                  data
                },
                "Analysis request failed."
              )
            );

            error.backendFailure = true;
            throw error;
          }

        } else if (!response.body) {
          const error = new Error(
            "The backend returned no progress stream. Check the backend server version."
          );

          error.backendFailure = true;
          throw error;

        } else {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();

          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();

            buffer += decoder.decode(
              value || new Uint8Array(),
              { stream: !done }
            );

            const events = buffer.split("\n\n");
            buffer = events.pop() || "";

            for (const eventText of events) {
              const eventName =
                eventText.match(/^event: (.+)$/m)?.[1];

              const payloadText =
                eventText.match(/^data: (.+)$/m)?.[1];

              if (!payloadText) continue;

              const payload = JSON.parse(payloadText);

              if (eventName === "progress" && stillSelected()) {
                setProcessStage(
                  safeText(payload.stage, "Preparing an answer")
                );
              }

              if (eventName === "complete") {
                answer = safeText(
                  payload.answer,
                  "I couldn't produce an answer."
                );

                answerSource = safeText(
                  payload.source,
                  "gemini"
                );

                answerCached = Boolean(payload.cached);
                answerRetryable = Boolean(payload.retryable);
                answerQueryContext = payload.queryContext || null;
                supportingDetails = safeText(payload.supportingDetails);
              }

              if (eventName === "failure") {
                const error = new Error(
                  safeText(
                    payload.error,
                    "Document analysis failed."
                  )
                );

                error.analysisFailed = true;
                error.apiStatus = payload.status;
                error.apiCode = payload.code;

                throw error;
              }
            }

            if (done) break;
          }

          if (!answer) {
            throw new Error("The connection closed before the answer arrived. Please retry.");
          }
        }

      } catch (progressError) {
        if(!stillSelected())return;
        if (
          progressError.analysisFailed ||
          progressError.backendFailure
        ) {
          throw progressError;
        }

        if (!answer) throw progressError;
      }

      // -----------------------------------------------
      // JSON FALLBACK
      // -----------------------------------------------

      if (useJsonFallback) {
        if(!stillSelected())return;
        setProcessStage("Preparing an answer");

        try {
          const { data } = await api.post(
            `/ai/ask`,
            {
              fileId: requestFileId,
              conversationId:requestConversationId,
              questionId:requestQuestionId,
              selectedSheet:requestSelectedSheet,
              question: q
            },{signal:controller.signal}
          );

          answer = safeText(
            data.answer,
            "I couldn't produce an answer."
          );

          answerSource = safeText(
            data.source,
            "gemini"
          );

          answerCached = Boolean(data.cached);
          answerRetryable = Boolean(data.retryable);
          answerQueryContext = data.queryContext || null;
          supportingDetails = safeText(data.supportingDetails);

        } catch (fallbackError) {
          throw new Error(
            apiErrorMessage(
              fallbackError,
              "The AI couldn’t complete this request. Please try again."
            )
          );
        }
      }

      // -----------------------------------------------
      // SAVE ANSWER
      // -----------------------------------------------

      if(!stillSelected())return;
      setProcessStage("Completed");

      const answerMessage = {
        role: "assistant",
        fileId:requestFileId,
        text: safeText(answer, "I couldn't produce an answer."),
        source: answerSource,
        cached: answerCached,
        ...(answerQueryContext?{queryContext:answerQueryContext}:{}),
        ...(supportingDetails ? { supportingDetails } : {}),

        ...(answerRetryable
          ? {
              retryRequest: {
                fileId: requestFileId,
                selectedSheet:requestSelectedSheet,
                question: q,
                questionId:requestQuestionId,
                retryCount:
                  (retryRequest?.retryCount || 0) +
                  (retryRequest ? 1 : 0)
              }
            }
          : {})
      };

      setMessages(current => [
        ...current,
        answerMessage
      ]);

      await api.post(
        `/conversations/${requestConversationId}/messages`,
        answerMessage,{signal:controller.signal}
      ).catch(() => {
        if(stillSelected())setNotice(
          "Answer is shown, but could not be saved to conversation history."
        );
      });

      refreshPersistentLists().catch(() => {});

    } catch (error) {
      if(!stillSelected())return;
      setProcessStage("");
      setQuestion(q);

      const errorMessage = {
        role: "assistant",
        text: apiErrorMessage(
          error,
          "The AI couldn’t complete this request. Please try again."
        ),

        retryRequest: {
          fileId: requestFileId,
          selectedSheet:requestSelectedSheet,
          question: q,
          questionId:requestQuestionId,
          retryCount: retryRequest
            ? (retryRequest.retryCount || 0) + 1
            : 0
        }
      };

      setMessages(current => [
        ...current,
        errorMessage
      ]);

      if (requestConversationId) {
        api.post(
          `/conversations/${requestConversationId}/messages`,
          {...errorMessage,fileId:requestFileId}
        ).catch(() => {});
      }

    } finally {
      if(openSequenceRef.current===requestSequence){busyRef.current=false;setBusy(false);}
      if(chatControllerRef.current===controller)chatControllerRef.current=null;
    }
  }

  // =====================================================
  // DASHBOARD STATISTICS
  // =====================================================

  const stats = [
    {
      label: "Uploaded files",
      value: dashboard.data?.uploadedFiles??'—',
      icon: Files,
      change: "PDFs and spreadsheets"
    },
    {
      label: "Total records",
      value:dashboard.data?.totalRecords??'—',
      icon: Users,
      change:"Rows across all worksheets"
    },
    {
      label: "Data columns",
      value: dashboard.data?.dataColumns??'—',
      icon: BarChart3,
      change: "Sum across all worksheets"
    },
    {
      label: "AI questions",
      value: dashboard.data?.aiQuestions??'—',
      icon: Bot,
      change: "Submitted across your workspace"
    }
  ];

  const chartData = dashboard.data?.activity||[];

  // =====================================================
  // SOURCE LABELS
  // =====================================================

  const sourceLabels = {
    "local-pdf": "Document evidence",
    "local-spreadsheet": "Spreadsheet calculations",
    "gemini-primary": "AI answer",
    "gemini-fallback": "AI answer",
    local: "Calculated locally",
    gemini: "Gemini answer"
  };

  // =====================================================
  // USER INTERFACE
  // =====================================================

  return (
    <div className="app-shell">

      {/* SIDEBAR */}

      <aside className="sidebar">

        <div className="brand">
          <BrandLogo className="sidebar-logo" />
          <img className="sidebar-eye" src={brandEye} width={64} height={64} alt="" />
        </div>

        <div className="workspace-label">
          WORKSPACE
        </div>

        <nav>
          {nav.map(([label, Icon]) => (
            <button
              key={label}
              className={`nav-item ${
                active === label ? "active" : ""
              }`}
              onClick={() => setActive(label)}
              aria-label={label}
            >
              <Icon size={18} />
              <span>{label}</span>

              {label === "AI Assistant" && (
                <i className="new-dot" />
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-conversations">
          <h4>RECENT CONVERSATIONS</h4>

          {loadingWorkspace ? (
            <small>Loading saved chats…</small>
          ) : (
            conversations.slice(0, 8).map(chat => (
              <button
                key={chat.id}
                className={
                  chat.id === currentConversationId
                    ? "selected"
                    : ""
                }
                title={`${safeText(chat.title, "Conversation")} · ${chat.messageCount || 0} messages`}
                onClick={() => restoreConversation(chat)}
              >
                <MessageSquareText size={14} />
                <span>
                  {safeText(chat.title, "Conversation")}
                </span>
              </button>
            ))
          )}

          {!loadingWorkspace &&
            conversations.length === 0 && (
              <small>No saved conversations</small>
            )}
        </div>

        <div className="sidebar-bottom">

          <button className="nav-item" onClick={onManageRecovery} title="Account Security">
            <Settings size={18} />
            <span>Settings</span>
          </button>

          <div className="profile">
            <div className="avatar">TV</div>

            <div>
              <b>{authUser?.username||'Account'}</b>
              <small>Private workspace</small>
            </div>

            <button type="button" className="icon-button" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={18} /></button>
          </div>

        </div>
      </aside>

      {/* MAIN CONTENT */}

      <main className="main">

        <header className="topbar">
          <BrandLogo className="topbar-logo" />
          <div className="crumb">
            Workspace <span>/</span> <b>{active}</b>
          </div>

          <div className="top-actions">
            <button className="icon-button">
              <CircleHelp size={19} />
            </button>

            <div className="top-avatar">TV</div>
          </div>
        </header>

        <div className="page">
          <label className="mobile-conversations">Conversation
            <select aria-label="Saved conversation" value={currentConversationId||''} disabled={loadingConversation||Boolean(uploadControllerRef.current)} onChange={event=>{if(event.target.value)restoreConversation({id:event.target.value});}}>
              <option value="">Choose saved conversation</option>
              {conversations.map(chat=><option key={chat.id} value={chat.id}>{safeText(chat.title,'Conversation')}</option>)}
            </select>
          </label>

          {/* WELCOME */}

          <div className="welcome-row">

            <div>
              <div className="eyebrow">
                <span className="eyebrow-dot" />
                AI-POWERED DATA WORKSPACE
              </div>

              <h1>
                {active === "Dashboard"
                  ? greeting
                  : active}
              </h1>

              <p className="subheading">
                {active === "My Documents"
                  ? "Upload, organize and explore your documents."
                  : active === "AI Assistant"
                      ? "Ask questions about your spreadsheets and PDFs."
                    : "Turn your spreadsheets into clear answers and actionable insights."}
              </p>
            </div>

            <button
              className="primary-button upload-button"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
            >
              <CloudUpload size={18} />

              {busy
                ? `Uploading ${progress}%`
                : "Upload file"}
            </button>

            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.xlsx,.csv,application/pdf"
              hidden
              onChange={e => {
                uploadExcel(e.target.files?.[0]);
                e.target.value = "";
              }}
            />

          </div>

          {/* NOTIFICATIONS */}

          {notice && (
            <div className="notice">
              <span>{safeText(notice)}</span>

              <button onClick={() => setNotice("")}>
                <X size={15} />
              </button>
            </div>
          )}

          {loadingWorkspace && (
            <div className="processing-status" role="status">
              <span className="loading-spinner" />
              Loading saved documents and conversations…
            </div>
          )}

          {loadingConversation && (
            <div className="processing-status" role="status">
              <span className="loading-spinner" />
              Restoring conversation…
            </div>
          )}

          {processStage && !(active === "AI Assistant" && chatControllerRef.current) && (
            <div
              className="processing-status"
              role="status"
              aria-live="polite"
            >
              {busy && <span className="loading-spinner" />}

              <span>{safeText(processStage)}</span>

              {busy && progress > 0 && progress < 100 && (
                <small>{progress}%</small>
              )}
            </div>
          )}

          {/* ================================================= */}
          {/* AI CHAT */}
          {/* ================================================= */}

          {active === "AI Assistant" ? (

            <section className="chat-layout">

              <div className="chat-card">

                <div className="card-heading">

                  <div>
                    <div className="heading-icon purple">
                      <Bot size={19} />
                    </div>

                    <div>
                      <h3>TechnoVaLens AI</h3>
                      <p>
                        {fileInfo ? "Ask questions about your spreadsheet or PDF." : "Ask a question or upload a spreadsheet or PDF."}
                      </p>
                    </div>
                  </div>

                  <button type="button" className="text-button" onClick={startGeneralChat} disabled={busy || loadingWorkspace || loadingConversation || Boolean(uploadControllerRef.current)}>
                    New chat
                  </button>

                </div>

                <div className="chat-messages">

                  {messages.map((m, i) => (
                    <div
                      key={i}
                      className={`message ${m.role}`}
                    >

                      <div className="message-avatar">
                        {m.role === "assistant"
                          ? <Sparkles size={16} />
                          : "You"}
                      </div>

                      <div className="bubble">

                        {m.role === "assistant" ? <ChatMarkdown text={safeText(m.text)} /> : safeText(m.text)}
                        {m.role === "assistant" && m.supportingDetails && (
                          <details className="answer-source">
                            <summary>Source and calculations</summary>
                            <ChatMarkdown text={safeText(m.supportingDetails)} />
                          </details>
                        )}

                        {m.source && (
                          <small className="answer-source">
                            {sourceLabels[m.source] ||
                              (m.cached
                                ? "Cached answer"
                                : "Analysis answer")}
                          </small>
                        )}

                        {m.retryRequest &&
                          (m.retryRequest.retryCount || 0) < 2 && (
                            <button
                              className="retry-answer"
                              disabled={busy}
                              onClick={() =>
                                askQuestion(
                                  undefined,
                                  m.retryRequest
                                )
                              }
                            >
                              {m.retryRequest.fileId ? "Retry with this uploaded file" : "Retry"}
                            </button>
                          )}

                      </div>
                    </div>
                  ))}

                  {busy && (
                    <div className="typing" role="status">
                      <span className="loading-spinner" aria-hidden="true" />
                      {safeText(processStage, "Preparing an answer")}
                    </div>
                  )}

                </div>

                <form
                  className="chat-input"
                  onSubmit={askQuestion}
                >
                  <input
                    value={question}
                    onChange={e => setQuestion(e.target.value)}
                    placeholder={fileInfo ? "Ask about your file…" : "Ask TechnoVaLens AI…"}
                    maxLength={4000}
                    disabled={busy || loadingWorkspace || loadingConversation || Boolean(currentConversationId && !fileInfo && !isGeneralChat)}
                  />

                  <button
                    aria-label="Send question"
                    disabled={!question.trim() || busy || loadingWorkspace || loadingConversation || Boolean(currentConversationId && !fileInfo && !isGeneralChat)}
                  >
                    <Send size={17} />
                  </button>
                </form>

                <div className="suggestions">
                  <span>Try asking:</span>

                  {[
                    "How many rows are there?",
                    "Summarise this sheet",
                    "Show the highest value"
                  ].map(x => (
                    <button
                      key={x}
                      onClick={() => setQuestion(x)}
                    >
                      {x}
                    </button>
                  ))}
                </div>

              </div>

              {/* CURRENT FILE */}

              <div className="side-card">

                <h3>Current file</h3>

                {fileInfo ? (

                  <>
                    <div className="workbook-icon">
                      {fileInfo.kind === "pdf"
                        ? <FileText size={23} />
                        : <FileSpreadsheet size={23} />}
                    </div>

                    <b>{safeText(fileInfo.fileName)}</b>

                    <p>
                      {fileDimensions(fileInfo)}
                    </p>

                    {fileInfo.kind === "spreadsheet" && (
                      <>
                        <div className="side-divider" />

                        <label className="chat-worksheet">Selected worksheet
                          <select aria-label="Chat worksheet" value={selectedSheet||''} disabled={busy||loadingConversation} onChange={event=>selectChatWorksheet(event.target.value)}>
                            <option value="">Choose a worksheet</option>
                            {(fileInfo.sheetNames||[]).map(name=><option key={name} value={name}>{name}</option>)}
                          </select>
                        </label>
                      </>
                    )}

                  </>

                ) : (

                  <div className="empty-small">
                    Upload a file to start chatting with its content.
                  </div>

                )}

              </div>

            </section>

          ) : active === "My Documents" ? (

            /* ================================================= */
            /* FILES PAGE */
            /* ================================================= */

            <section className="content-card">

              <div className="section-title">

                <div>
                  <h3>Your files</h3>
                  <p>
                    Upload, organize and explore your documents.
                  </p>
                </div>

                <button
                  className="secondary-button"
                  onClick={() => inputRef.current?.click()}
                >
                  <CloudUpload size={16} />
                  Browse files
                </button>

              </div>

              <div
                className={`dropzone ${
                  dragging ? "dragging" : ""
                }`}
                onDragOver={e => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => {
                  e.preventDefault();
                  setDragging(false);
                  uploadExcel(e.dataTransfer.files?.[0]);
                }}
              >

                <CloudUpload size={30} />

                <b>Drop a file here to upload</b>

                <p>PDF, XLSX or CSV · up to 50 MB</p>

                <button
                  type="button"
                  className="primary-button"
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                >
                  Browse files
                </button>

                {busy && (
                  <div
                    className="upload-progress"
                    role="status"
                  >
                    <span
                      style={{ width: `${progress}%` }}
                    />

                    <small>
                      {safeText(processStage)}{" "}
                      {processStage==='Uploading file' && progress > 0 ? `${progress}%` : ""}
                    </small>
                  </div>
                )}
                {busy && uploadControllerRef.current && <button type="button" className="secondary-button" onClick={()=>{const controller=uploadControllerRef.current;if(!controller)return;api.delete(`/files/upload-status/${controller.jobId}`).catch(()=>{});controller.abort();}}>Cancel upload</button>}

              </div>

              {/* SAVED FILES */}

              <div className="saved-files">

                <h3>Previously uploaded files</h3>

                {loadingWorkspace ? (

                  <p>Loading saved files…</p>

                ) : documents.length ? (

                  documents.map(document => (
                    <div
                      className="file-row"
                      key={document.fileId}
                    >

                      <div className="file-symbol">
                        {document.kind === "pdf"
                          ? <FileText />
                          : <FileSpreadsheet />}
                      </div>

                      <div className="file-meta">

                        <b>
                          {safeText(document.fileName)}
                        </b>

                        <small>
                          {fileDimensions(document)}
                          {" · "}
                          {document.uploadedAt
                            ? new Date(document.uploadedAt).toLocaleDateString()
                            : ""}
                        </small>

                      </div>

                      <button
                        className="text-button"
                        disabled={loadingConversation}
                        onClick={() => openDocument(document)}
                      >
                        Open
                      </button>

                    </div>
                  ))

                ) : (

                  <p>No saved files yet.</p>

                )}

              </div>

              {/* SELECTED FILE */}

              {fileInfo && (

                <>

                  <div className="file-row">

                    <div className="file-symbol">
                      {fileInfo.kind === "pdf"
                        ? <FileText />
                        : <FileSpreadsheet />}
                    </div>

                    <div className="file-meta">

                      <b>{safeText(fileInfo.fileName)}</b>

                      <small>
                        {safeText(fileInfo.type)}
                        {" · "}
                        {file
                          ? `${(file.size / 1024).toFixed(1)} KB`
                          : "Uploaded"}
                        {" · "}
                        {fileDimensions(fileInfo)}
                      </small>

                    </div>

                    <span className="file-status">
                      Uploaded
                    </span>

                    <button
                      className="remove-file"
                      aria-label="Remove uploaded file"
                      title="Remove file"
                      onClick={removeFile}
                    >
                      <Trash2 size={17} />
                    </button>

                  </div>

                  {/* PDF PREVIEW */}

                  {fileInfo.kind === "pdf" ? (

                    <div className="document-preview">

                      <h4>Document preview</h4>

                      {fileInfo.extractionWarning && (
                        <p className="extraction-warning">
                          {safeText(fileInfo.extractionWarning)}
                        </p>
                      )}

                      <pre>
                        {safeText(fileInfo.preview) ||
                          (fileInfo.extractionWarning
                            ? "No selectable text was extracted from this PDF."
                            : "")}

                        {fileInfo.previewTruncated
                          ? "\n\nPreview shortened. Ask AI about the full extracted document."
                          : ""}
                      </pre>

                    </div>

                  ) : (

                    /* SPREADSHEET PREVIEW */

                    <>

                      <div className="table-wrap">

                        <table>

                          <thead>
                            <tr>
                              {columns.map(column => (
                                <th key={column}>
                                  {column}
                                </th>
                              ))}
                            </tr>
                          </thead>

                          <tbody>

                            {preview.map((row, i) => (
                              <tr key={i}>
                                {columns.map(column => (
                                  <td key={column}>
                                    {safeText(row[column])}
                                  </td>
                                ))}
                              </tr>
                            ))}

                          </tbody>

                        </table>

                      </div>

                      <p className="table-foot">
                        Showing up to 10 preview rows.
                      </p>

                    </>

                  )}

                </>

              )}

            </section>

          ) : active === "Dashboard" ? (

            /* ================================================= */
            /* DASHBOARD */
            /* ================================================= */

            <>

              {dashboard.status==='loading'&&<p role="status">Loading dashboard…</p>}
              {dashboard.status==='error'&&<div className="notice" role="alert">{dashboard.error}<button className="text-button" onClick={dashboard.retry}>Retry dashboard</button></div>}

              <div className="stats-grid">

                {stats.map(({ label, value, icon: Icon, change }) => (
                  <div className="stat-card" key={label}>

                    <div className="stat-top">
                      <span>{label}</span>

                      <div className="stat-icon">
                        <Icon size={18} />
                      </div>
                    </div>

                    <strong>{value}</strong>

                    <small>{change}</small>

                  </div>
                ))}

              </div>

              <div className="dashboard-grid">

                {/* ACTIVITY CHART */}

                <section className="content-card chart-card">

                  <div className="section-title">

                    <div>
                      <h3>Workspace activity</h3>
                      <p>
                        Overview of recent workspace activity
                      </p>
                    </div>

                    <select className="period-button" aria-label="Activity date range" value={activityDays} onChange={event=>setActivityDays(Number(event.target.value))}>
                      {[7,30,90].map(days=><option key={days} value={days}>Last {days} days</option>)}
                    </select>

                  </div>

                  <div className="chart-area">

                    {dashboard.status!=='success'?<div className="empty-state" role="status">{dashboard.status==='loading'?'Loading activity…':'Activity unavailable'}</div>:!dashboard.data.hasActivity?<div className="empty-state">No activity yet</div>:<ResponsiveContainer
                      width="100%"
                      height="100%"
                    >

                      <AreaChart data={chartData}>

                        <defs>
                          <linearGradient
                            id="purpleFill"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor="#8B5CF6"
                              stopOpacity={0.2}
                            />

                            <stop
                              offset="100%"
                              stopColor="#8B5CF6"
                              stopOpacity={0}
                            />
                          </linearGradient>
                        </defs>

                        <CartesianGrid
                          stroke="#F0EDF7"
                          vertical={false}
                        />

                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{
                            fill: "#9691A5",
                            fontSize: 13
                          }}
                        />

                        <YAxis
                          allowDecimals={false}
                          axisLine={false}
                          tickLine={false}
                          tick={{
                            fill: "#9691A5",
                            fontSize: 13
                          }}
                        />

                        <Tooltip labelFormatter={(_label,payload)=>payload?.[0]?.payload?.date||''} formatter={value=>[value,'Uploads + AI questions']}/>

                        <Area
                          type="monotone"
                          dataKey="value"
                          stroke="#8052D6"
                          strokeWidth={2.5}
                          fill="url(#purpleFill)"
                        />

                      </AreaChart>

                    </ResponsiveContainer>}

                  </div>

                </section>

                {/* QUICK ACTIONS */}

                <section className="content-card quick-card">

                  <div className="section-title">

                    <div>
                      <h3>Quick actions</h3>
                      <p>Jump back into your workflow</p>
                    </div>

                  </div>

                  <button onClick={() => setActive("My Documents")}>

                    <div className="quick-icon">
                      <CloudUpload />
                    </div>

                    <div>
                      <b>Upload a file</b>
                      <small>Add a PDF or spreadsheet</small>
                    </div>

                    <span>→</span>

                  </button>

                  <button onClick={() => setActive("AI Assistant")}>

                    <div className="quick-icon">
                      <Bot />
                    </div>

                    <div>
                      <b>Ask AI about data</b>
                      <small>Get answers in seconds</small>
                    </div>

                    <span>→</span>

                  </button>

                  <button onClick={() => setActive("Reports")}>

                    <div className="quick-icon">
                      <TrendingUp />
                    </div>

                    <div>
                      <b>View reports</b>
                      <small>Explore data insights</small>
                    </div>

                    <span>→</span>

                  </button>

                </section>

              </div>

              {/* RECENT FILE */}

              <section className="content-card recent-card">

                <div className="section-title">

                  <div>
                    <h3>Recent files</h3>
                    <p>
                      Your latest uploaded document or spreadsheet
                    </p>
                  </div>

                  <button
                    className="text-button"
                    onClick={() => setActive("My Documents")}
                  >
                    View all
                  </button>

                </div>

                {dashboard.status!=='success'?<div className="empty-state">{dashboard.status==='loading'?'Loading recent files…':'Recent files unavailable'}</div>:dashboard.data.recentFiles.length ? dashboard.data.recentFiles.map(recentFile=>(

                  <div className="file-row" key={recentFile.fileId}>

                    <div className="file-symbol">
                      {recentFile.kind === "pdf"
                        ? <FileText />
                        : <FileSpreadsheet />}
                    </div>

                    <div className="file-meta">

                      <b>{safeText(recentFile.fileName)}</b>

                      <small>
                        {fileDimensions(recentFile)}
                      </small>

                    </div>

                    <span className="file-status">
                      Ready
                    </span>

                  </div>

                )) : (

                  <div className="empty-state">

                    <div className="empty-icon">
                      <FileText size={25} />
                    </div>

                    <b>No files yet</b>

                    <p>
                      Upload a PDF or spreadsheet to explore its content.
                    </p>

                    <button
                      className="secondary-button"
                      onClick={() => inputRef.current?.click()}
                    >
                      Browse files
                    </button>

                  </div>

                )}

              </section>

            </>

          ) : active === "Reports" ? (

            <AnalyticsReports
              page={active}
              files={documents}
              selectedId={selectedWorkbookId}
              onSelect={id => {
                setSelectedWorkbookId(id);
                try { localStorage.setItem(storageKey('selectedWorkbookId'), id); } catch { /* Storage may be disabled. */ }
              }}
            />

          ) : (

            /* ================================================= */
            /* OTHER PAGES */
            /* ================================================= */

            <section className="content-card placeholder">

              <div className="empty-icon">
                <BarChart3 size={26} />
              </div>

              <h3>{active} is coming next</h3>

              <p>
                This section will be connected to your uploaded
                workbook in the next development phase.
              </p>

              <button
                className="primary-button"
                onClick={() => setActive("Dashboard")}
              >
                Back to dashboard
              </button>

            </section>

          )}

          {/* FOOTER */}

          <footer>
            © 2026 TECHNOVALENS
            <span>Intelligent Excel. Clearer decisions.</span>
          </footer>

        </div>
      </main>
    </div>
  );
}
