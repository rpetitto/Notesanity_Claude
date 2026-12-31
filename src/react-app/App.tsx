import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useDistrict, useSession } from "./lib/session";
import { Spinner, ErrorNote } from "./components/Shell";
import { api } from "./lib/api";
import { usePrefetchScreens } from "./lib/prefetch";
import Landing from "./pages/Landing";
import RolePicker from "./pages/RolePicker";
import Birthday from "./components/Birthday";
const Waiting = lazy(() => import("./pages/Waiting"));
const Parent = lazy(() => import("./pages/Parent"));
import TeacherHome from "./pages/TeacherHome";
import StudentHome from "./pages/StudentHome";
import ClassView from "./pages/ClassView";
import Gradebook from "./pages/Gradebook";
import Settings from "./pages/Settings";
// Loaded on demand: the admin console pulls in a canvas data grid that no
// student or teacher has any reason to download.
const Admin = lazy(() => import("./pages/Admin"));

import SharePage, { PendingShare } from "./pages/SharePage";
import TeacherAssignments from "./pages/TeacherAssignments";
import TeacherNotebooks from "./pages/TeacherNotebooks";

/*
 * The screens behind a list — a notebook open, grading, Live, the library —
 * load as their own files, so the app starts on the code for the lists alone.
 * All of them are then fetched in the background once the first screen is up
 * (see `warmScreens`), so opening one later doesn't wait on a download.
 */
const screens = {
  NotebookEditor: () => import("./pages/NotebookEditor"),
  Workspace: () => import("./pages/Workspace"),
  Grading: () => import("./pages/Grading"),
  CheckByQuestion: () => import("./pages/CheckByQuestion"),
  AssignmentEditor: () => import("./pages/AssignmentEditor"),
  LiveClass: () => import("./pages/LiveClass"),
  UploadNotebook: () => import("./pages/UploadNotebook"),
  PageLibrary: () => import("./pages/PageLibrary"),
  StudentNotebook: () => import("./pages/StudentNotebook"),
  Family: () => import("./pages/Family"),
};
const NotebookEditor = lazy(screens.NotebookEditor);
const Workspace = lazy(screens.Workspace);
const Grading = lazy(screens.Grading);
const CheckByQuestion = lazy(screens.CheckByQuestion);
const AssignmentEditor = lazy(screens.AssignmentEditor);
const LiveClass = lazy(screens.LiveClass);
const UploadNotebook = lazy(screens.UploadNotebook);
const PageLibrary = lazy(screens.PageLibrary);
const StudentNotebook = lazy(screens.StudentNotebook);
const StudentNotebookList = lazy(() => screens.StudentNotebook().then((m) => ({ default: m.StudentNotebookList })));
const FamilyHome = lazy(() => screens.Family().then((m) => ({ default: m.FamilyHome })));
const FamilyChild = lazy(() => screens.Family().then((m) => ({ default: m.FamilyChild })));
const FamilyNotebookView = lazy(() => screens.Family().then((m) => ({ default: m.FamilyNotebookView })));

/** Fetch every screen's code once the first one has had the network to itself. */
function useWarmScreens(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return;
    const t = setTimeout(() => {
      for (const load of Object.values(screens)) void load().catch(() => { /* tried again when opened */ });
    }, 1500);
    return () => clearTimeout(t);
  }, [signedIn]);
}

/**
 * A student who reaches `/assignments/:id` (e.g. a stale link, or a share) never
 * belongs on the teacher grading screen — send them straight to their own
 * workspace for that assignment's notebook instead.
 */
function StudentAssignmentRedirect() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const { data, isLoading, error } = useQuery({
    queryKey: ["assignment", assignmentId],
    queryFn: () => api.get<{ assignment: { notebookId: string } }>(`/api/assignments/${assignmentId}`),
    enabled: !!assignmentId,
  });

  if (isLoading) return <Spinner label="Opening assignment…" />;
  if (error || !data) return <ErrorNote error={(error as Error) ?? new Error("Assignment not found")} />;
  return <Navigate to={`/notebooks/${data.assignment.notebookId}?assignment=${assignmentId}`} replace />;
}

/**
 * Routes `/assignments/:id` by how the person is in *that* class — whoever
 * teaches it grades, everyone else does the work. Asked of the class, not the
 * account: a teacher can be enrolled as a student in someone else's class
 * (trying it out, or taking a course), and sending them to grade a class they
 * don't teach dead-ended.
 */
function AssignmentRoute() {
  const { user } = useSession();
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const probe = useQuery({
    queryKey: ["assignment", assignmentId],
    queryFn: () => api.get<{ isTeacher?: boolean; assignment: { notebookId: string } }>(`/api/assignments/${assignmentId}`),
    enabled: !!assignmentId && user?.role === "teacher",
  });
  if (user?.role !== "teacher") return <StudentAssignmentRedirect />;
  if (probe.isLoading) return <Spinner label="Opening assignment…" />;
  return probe.data && probe.data.isTeacher === false ? <StudentAssignmentRedirect /> : <Grading />;
}

/**
 * Keep everyone on the right address. A signed-in person whose school works on
 * its own address (woodward.notesanity.com) is moved there, and everyone else
 * is moved to the main one; a signed-out visitor on a name no school owns goes
 * to the main site. The session cookie covers every address, so moving never
 * signs anyone out. Returns true while a move is under way.
 */
function useRightAddress(signedIn: boolean, home: string | null, loading: boolean): boolean {
  const district = useDistrict();
  let target: string | null = null;
  if (!loading) {
    if (signedIn && home && home !== window.location.origin) target = home;
    else if (!signedIn && district.data?.subdomain && !district.data.district && district.data.mainOrigin) {
      target = district.data.mainOrigin;
    }
  }
  useEffect(() => {
    if (target) window.location.replace(target + window.location.pathname + window.location.search + window.location.hash);
  }, [target]);
  return !!target;
}

export default function App() {
  // Where a parent's email leads. It works whoever is signed in on this device, and signs nobody in.
  const { pathname } = useLocation();
  return pathname === "/parent" ? <Suspense fallback={<Spinner />}><Parent /></Suspense> : <SignedInApp />;
}

function SignedInApp() {
  const session = useSession();
  const { user, isLoading, error } = session;
  const moving = useRightAddress(!!user, session.home, isLoading);
  usePrefetchScreens(user?.ageGate ? undefined : user?.role === "teacher" || user?.role === "student" ? user.role : undefined);
  useWarmScreens(!!user && user.role !== "pending" && !user.ageGate);

  if (isLoading || moving) return <Spinner label="Starting Notesanity…" />;
  // A signed-in Google account can still be refused (wrong email domain), so the
  // reason has to reach the landing page — otherwise sign-in silently loops.
  if (!user) {
    return (
      <Routes>
        <Route path="/share/:token" element={<SharePage />} />
        <Route path="*" element={<Landing error={error} />} />
      </Routes>
    );
  }
  if (user.role === "pending") {
    return (
      <Routes>
        <Route path="*" element={<RolePicker />} />
      </Routes>
    );
  }

  // A student no school speaks for: how old they are first, then a parent if they're under 13.
  if (user.ageGate === "ask") return <Birthday />;
  if (user.ageGate === "waiting") return <Suspense fallback={<Spinner />}><Waiting /></Suspense>;

  // A family account sees its children and its settings, and nothing else.
  if (user.role === "guardian") {
    return (
      <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/family" element={<FamilyHome />} />
        <Route path="/family/:studentId" element={<FamilyChild />} />
        <Route path="/family/:studentId/notebooks/:notebookId" element={<FamilyNotebookView />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/share/:token" element={<SharePage />} />
        <Route path="*" element={<Navigate to="/family" replace />} />
      </Routes>
      </Suspense>
    );
  }

  const home = user.role === "teacher" ? "/classes" : "/work";

  return (
    <>
    <PendingShare role={user.role} />
    <Suspense fallback={<Spinner />}>
    <Routes>
      <Route path="/" element={<Navigate to={home} replace />} />
      <Route path="/classes" element={<TeacherHome />} />
      <Route path="/classes/:classId" element={<ClassView />} />
      <Route path="/classes/:classId/upload" element={<UploadNotebook />} />
      <Route path="/classes/:classId/gradebook" element={<Gradebook />} />
      <Route path="/classes/:classId/assignments/new" element={<AssignmentEditor />} />
      <Route path="/classes/:classId/students/:studentId" element={<StudentNotebookList />} />
      <Route path="/classes/:classId/students/:studentId/notebooks/:notebookId" element={<StudentNotebook />} />
      <Route path="/assignments" element={<TeacherAssignments />} />
      <Route path="/library" element={<PageLibrary />} />
      <Route path="/notebooks" element={<TeacherNotebooks />} />
      <Route path="/templates/upload" element={<UploadNotebook />} />
      <Route path="/assignments/:assignmentId" element={<AssignmentRoute />} />
      <Route path="/assignments/:assignmentId/edit" element={<AssignmentEditor />} />
      <Route path="/assignments/:assignmentId/check" element={<CheckByQuestion />} />
      <Route path="/notebooks/:notebookId/edit" element={<NotebookEditor />} />
      <Route path="/notebooks/:notebookId/live" element={<LiveClass />} />
      <Route path="/share/:token" element={<SharePage />} />
      <Route path="/notebooks/:notebookId" element={<Workspace />} />
      <Route path="/work" element={<StudentHome />} />
      <Route path="/settings" element={<Settings />} />
      {/* A teacher can be a parent at the school too. */}
      <Route path="/family" element={<FamilyHome />} />
      <Route path="/family/:studentId" element={<FamilyChild />} />
      <Route path="/family/:studentId/notebooks/:notebookId" element={<FamilyNotebookView />} />
      <Route path="/admin" element={<Suspense fallback={<Spinner label="Loading admin…" />}><Admin /></Suspense>} />
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
    </Suspense>
    </>
  );
}
