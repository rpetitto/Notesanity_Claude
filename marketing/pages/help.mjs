import { layout } from "../layout.mjs";
import { BETA_FREE } from "../../src/shared/plans.mjs";

/**
 * The help center.
 *
 * Written from what the app actually does today, not from what it might do —
 * a help page that describes a feature which isn't there costs more support
 * time than it saves. Video and longer documentation are planned to sit
 * alongside these, which is why each answer is short and self-contained rather
 * than one long tour.
 */

const qa = (q, a) => `
  <details class="card" style="margin-bottom:12px">
    <summary style="cursor:pointer;font-family:var(--display);font-size:18px;font-weight:700;list-style:none">${q}</summary>
    <div style="margin-top:12px" class="quiet">${a}</div>
  </details>`;

/** Every Q&A on the page, collected as it renders, for the FAQ schema. */
const ALL = [];

const group = (title, items) => (ALL.push(...items), `
  <h2 id="${title.toLowerCase().replace(/[^a-z]+/g, "-")}">${title}</h2>
  ${items.map(([q, a]) => qa(q, a)).join("")}`);

const stripTags = (html) =>
  String(html).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

export default () => {
  // The body is built first: `group()` fills ALL as it renders, so the schema
  // below is generated from exactly the questions the page shows. They cannot
  // drift, because one is a function of the other.
  const body = BODY();
  return layout({
    schema: {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: ALL.map(([q, a]) => ({
        "@type": "Question",
        name: stripTags(q),
        acceptedAnswer: { "@type": "Answer", text: stripTags(a) },
      })),
    },
    path: "/help",
    title: "Help center",
    description:
      "Answers about building notebooks, assigning work, grading, students' own notebooks, sign-in and offline behavior in Notesanity.",
    body,
  });
};

const BODY = () => `
<section>
  <div class="wrap narrow">
    <p class="eyebrow">Help center</p>
    <h1>How Notesanity works</h1>
    <p class="lede">
      Short answers to the questions we're asked most. Walkthrough videos and fuller
      documentation are on the way; if something here doesn't cover it,
      <a href="mailto:support@notesanity.com">email us</a> and we'll answer and add it.
    </p>

    ${group("Getting started", [
      [
        "Is Notesanity free?",
        BETA_FREE
          ? `Yes, while we're in beta. You'll get a full semester's notice before that changes, and
             the Free plan stays after the beta. See <a href="/pricing">pricing</a> for what's coming.`
          : `There's a Free plan to start, and Pro when you outgrow it. See
             <a href="/pricing">pricing</a>.`,
      ],
      [
        "Who makes Notesanity?",
        `It's built by a teacher at Woodward Academy, and used by its students.`,
      ],
      [
        "Is there a quick way to learn it?",
        `Yes. Every teacher gets a notebook called <b>Getting started with Notesanity</b> under
         <b>Notebooks</b> &rarr; <b>Templates</b>. Each page has one thing to try right on the page:
         writing, adding pages and answer boxes, handing a notebook out, assigning and grading. The
         first section takes about ten minutes. It's yours to edit or delete, and
         <b>Settings</b> &rarr; <b>Get the latest guide</b> gives you a fresh copy any time.`,
      ],
      [
        "How do I sign in?",
        `Three ways: <b>Continue with Google</b> using your school account, a
         <b>sign-in link</b> emailed to you, or an email and password. They all reach the same
         account — the address is what identifies you, not the method. An emailed link opens a page
         with one button; press it and you're in. Setting up a password sends a link to confirm the
         address first; your password works once you've pressed the button there.
         Forgot it? <b>Forgotten it?</b> on the sign-in page emails a link, and the page it opens lets you choose a
         new one, which signs you out everywhere else. You can add or change a password any time
         in <b>Settings</b>.`,
      ],
      [
        "I left myself signed in on another computer. What do I do?",
        `Open <b>Settings</b> and choose <b>Sign out everywhere</b>. Every device signed in to your
         account, including the one you're on, has to sign in again. Changing your password also signs out
         your other devices, and either one cancels a sign-in link you haven't opened yet.`,
      ],
      [
        "Can we sign in with Clever or ClassLink?",
        `Yes, once it's set up for your district — <a href="/contact">ask us</a>. Your school's admin
         then links your Clever district or ClassLink tenant under <b>My School</b>, and
         <b>Continue with Clever</b> or <b>Continue with ClassLink</b> signs teachers and students
         into the account their email already has. It only works for your school's own domains, and
         only from the district you linked. Your district has to share each person's email address,
         since that's how accounts are matched.`,
      ],
      [
        "Why hasn't my sign-in link arrived?",
        `Check your spam folder first. School mail systems filter unfamiliar senders hard, and
         Notesanity is a new sender. If you administer your school's email, allowlisting
         <b>notesanity.com</b> fixes it for everyone at once. Signing in with Google avoids email
         entirely and is the most reliable route at a school.`,
      ],
      [
        "Can I see the walkthrough again?",
        `Yes. The short tours that appear the first time you open your home screen, a class or a
         notebook can be started over under <b>Settings</b> &rarr; <b>Guided tours</b>. Skipping
         one only hides it until you ask for it back.`,
      ],
      [
        "How is Notesanity different from Kami, OneNote or Google Classroom?",
        `Notesanity keeps the whole loop in one place: build a notebook from a worksheet, give every
         student their own copy, assign pages, and grade on the page they wrote on. The
         <a href="/compare">comparison page</a> goes product by product, including where each is
         stronger.`,
      ],
      [
        "Who can create an account?",
        `Any teacher who is 18 or older. Sign-in asks who you are first — teacher, student, or parent or
         guardian. A teacher whose school is on Notesanity uses their school address and joins it, and
         an admin confirms them first if staff and students share an email domain. Any other
         teacher gets a classroom of their own on the Free plan. Students sign in with their
         school address, or with a class code from a teacher who has their own classroom. Parents
         and guardians use any address with a family code. Personal addresses like Gmail never
         count as a school's, and an admin can change anyone's role from the <b>Admin</b> page.`,
      ],
      [
        "My school isn't on Notesanity. Can I still use it?",
        `Yes. Choose <b>Teacher</b> and sign in with any address, and you get a classroom of your own:
         the same app, on the Free plan, with Pro when you want it. Your students join with your
         class's code — they choose <b>Student</b>, enter it, and sign in with any address — or you
         invite them by email. Students under 13 need a parent's permission first, so give them the
         code rather than adding them yourself. Nobody else lands in your classroom.`,
      ],
      [
        "Can children under 13 use it?",
        `Yes. At a school on Notesanity, the school gives the permission US law asks for, and nothing
         changes for you. In a classroom you've opened on your own, a parent does. We ask each new
         student when they were born, and don't keep the date. A student under 13 types a parent's
         email address, and we send that person one button to press. Until they do, the student can
         open your notebooks and try them, but nothing is saved. After a yes they're in your class,
         without voice recording and without anything going to Google Classroom.`,
      ],
      [
        "A student under 13 is waiting for a parent. What can I do?",
        `Ask the parent to look for our email, in the spam folder too. The student can send it again or
         correct the address from their own screen. You won't see who is waiting. If no parent says yes
         within 14 days, or one says no, we delete the account, and your class's <b>Roster</b> tells you
         that a student couldn't join.`,
      ],
    ])}

    ${group("Families", [
      [
        "Can parents see their child's work?",
        `Yes, when your school has family access on and a teacher or admin has given them their
         child's family code. They see that child's assignments — what's due, what's started,
         what's handed in — the grades and feedback once you return them, and the child's notebooks
         with their writing and your marks. They can look but not change anything, and they never
         see other students.`,
      ],
      [
        "How do I give a family access?",
        `Open the class, choose <b>Roster</b>, then <b>Families</b>. Every student has a code: email
         it to a family, copy their link, or <b>Print codes to send home</b> for a slip per student.
         One code works for every parent or guardian in a family. The same list shows who is linked,
         and removes anyone who shouldn't be.`,
      ],
      [
        "I'm a parent. How do I sign in?",
        `Go to the sign-in page, choose <b>Parent or guardian</b>, and enter the family code from your
         child's teacher, then sign in with Google or any email address. Next time you won't need the
         code. Another child at the school has their own code: add it from <b>My children</b>.`,
      ],
      [
        "A code has been shared too widely. What do I do?",
        `Make a new one: in <b>Families</b>, the refresh button beside the student retires the old code
         straight away. Families already linked stay linked; remove any who shouldn't be from the
         same list. An admin can switch family access off for the whole school from the <b>Admin</b>
         page, which closes every family view until it's turned back on.`,
      ],
      [
        "Can a student use a family code?",
        `No. Codes go home on paper, so a student account can't use one — otherwise a classmate who
         picked one up could read another child's work.`,
      ],
    ])}

    ${group("Building notebooks", [
      [
        "What can I turn into a notebook?",
        `A PDF, a Word document or a PowerPoint deck — the last two are converted through your
         own Google Drive, so the file never passes through us as anything but a PDF. You can
         also pick a file straight out of Drive, or start from blank paper.`,
      ],
      [
        "Can I give a notebook to another teacher?",
        `Yes. <b>Send a copy to a colleague</b>, in the notebook's &#8943; menu (or a template's), makes
         a link. A teacher who opens it adds their own copy to their templates: the pages, answer
         boxes and answer keys, and your writing on the pages. No student work ever goes with it, and
         their copy changing doesn't change yours. <b>Stop sharing</b> switches the link off.`,
      ],
      [
        "Can AI make a worksheet for me?",
        `Yes: <b>Add page</b> &rarr; <b>Design with AI</b>. Describe the page, optionally attach a
         passage, a PDF, a photo or the page you're on, and you get a page with answer boxes already
         placed; ask for changes in plain words before you add it. Free includes 1 AI page a month
         and Pro 50, during the beta too; changes and retries don't count. It draws simple diagrams,
         tables and organizers but not pictures. Questions with one short right answer come with a
         drafted answer key on the box, never printed, for you to check. Only your description and
         what you attach are sent to Anthropic, never anything about your students.`,
      ],
      [
        "Do the links in my worksheet still work?",
        `Yes. Web and email links in a PDF, Word or PowerPoint file stay where they were, and open
         in a new tab when a student taps them; students see a dashed outline and the site's icon
         on each one, so they know it's there. Links from one page of the file to another (a
         contents page, say) aren't kept. A notebook made before September 24, 2026 kept only the
         words: choose <b>Add element</b> &rarr; <b>Link</b> and it offers to put that page's links back.`,
      ],
      [
        "How do I copy or delete a box I've placed?",
        `Right-click it, or press and hold it on a tablet, for <b>Duplicate</b> and <b>Delete</b>. With
         a box selected, <b>Delete</b> and <b>Ctrl+D</b> (<b>⌘D</b> on a Mac) do the same. Deleting
         shows an <b>Undo</b> for a few seconds, and a box you bring back still has every answer
         students typed into it.`,
      ],
      [
        "Can I add a link of my own?",
        `Two ways. <b>Add element</b> &rarr; <b>Link</b>: drag a box, paste the address, and type
         what it says. Under <b>Students see</b>, choose <b>A button</b> (the site's icon and your
         words, drawn on the page) or <b>An outline over the page</b>, for words or a picture that are
         already there. In a <b>Text</b> block, select words and press the link button. Addresses
         have to be web or email addresses.`,
      ],
      [
        "Can I reuse a page in another notebook?",
        `Yes — that's the page library. Right-click a page in the page list (on a tablet, press and hold
         it) and choose <b>Save to library</b>, then add it to any other notebook with <b>Add page</b>
         &rarr; <b>From your library</b>.
         Its answer boxes and your own markup come across; nobody's work does. The saved copy stands on
         its own, so changing or deleting the original notebook doesn't touch it.
         To put one page into several notebooks at once, open <b>Library</b>, press <b>Add to notebooks</b>
         on the page and tick the notebooks. Choose <b>Show to students now</b>, or <b>Keep as a draft</b>
         to add it hidden and show it from the notebook's page list when you're ready.`,
      ],
      [
        "Can I use one notebook in several classes?",
        `Yes \u2014 make it a <b>template</b>. On the <b>Notebooks</b> tab, <b>New template</b> builds a
         notebook that belongs to you rather than to a class. <b>Push to classes…</b> in its menu puts it
         into as many of your classes as you tick, each as a draft for you to publish there. To push several
         templates together, press <b>Select</b> above them first. When you add pages or answer boxes to the template
         later, <b>Send updates</b> gives every class the new material. It only ever adds: a page you
         changed in one class, or work students have done there, is never overwritten, and a change to
         something already in the classes has to be made in each class.`,
      ],
      [
        "Can I give the same assignment to several classes?",
        `Yes, when they have copies of the same template. Creating an assignment over one of those
         notebooks shows <b>Also assign in</b>, listing your other classes that have it; tick them and
         give each its own release and due dates. Each class gets its own assignment, graded and returned
         on its own, and changing one later doesn't change the others. A page you added to just one
         class's copy can't carry over, and a class where the notebook isn't published yet gets the
         assignment as a draft. Notebooks uploaded straight into one class aren't linked, so they don't
         offer this.`,
      ],
      [
        "A student joined late. Do they get the work I've already set?",
        `You choose. When students join after you've set work, by class code, by invite or from a
         Classroom sync, Notesanity asks which of the class's assignments they should get, all ticked to
         start with. Anything due before a date you pick (a week from today unless you change it) gets
         that date for them, so they don't start out missing work; everyone else keeps the class's dates.
         Anything you untick is <b>excused</b>: it doesn't show up for them or their family, and the
         gradebook shows <b>Excused</b> rather than <b>Missing</b>. <b>Not now</b> leaves a reminder on the
         class page. To change your mind about one assignment later, open that student while you grade it
         and use <b>Excuse this student</b> or <b>Give it to them after all</b>.`,
      ],
      [
        "Can I put a whole document into my page library?",
        `Yes. On the Library page, <b>Add pages</b> takes a PDF, Word or PowerPoint file, or one from
         Google Drive, shows you every page in it with none ticked, and saves the ones you tick (or
         <b>Choose all</b>). Each becomes its own entry, named after the file and its page number;
         rename one later from its <b>⋯</b> menu.`,
      ],
      [
        "Can I show a notebook on the projector?",
        `Choose <b>View</b> &rarr; <b>Present</b> in a notebook. It goes full screen with only the
         pages showing \u2014 one at a time with the arrow keys, or the whole notebook scrolling \u2014 and
         includes writing you haven't sent to students yet. <b>Annotate</b> brings up the pen, highlighter
         and the rest for working an example in front of the class; that writing stays on screen until
         you stop presenting and is never saved or sent to students. Escape brings the editor back.`,
      ],
      [
        "What blank paper is there?",
        `Lined (wide or college), graph, dot grid, music staves, engineering, isometric, a
         coordinate plane, or plain blank — in eight rule colors, and you choose how many
         pages, up to 100. You can add more pages at any time.`,
      ],
      [
        "What can I put on a page?",
        `Text boxes, checkboxes, dropdowns, prompts with an answer area, image uploads and audio
         recordings for students to fill in — plus text, pictures and links of your own that are
         part of the page rather than something to answer. They're all under <b>Add element</b>: pick
         one, then tap the page to place it, or drag to give it a size.`,
      ],
      [
        "How does a notebook reach my students?",
        `Press <b>Publish to students</b> and every student in the class gets their own copy.
         Change something later — a typo, an extra page — and <b>Update student notebooks</b>
         sends the change to all of them at once; their writing stays exactly where they put it.
         Publishing is separate from assigning: a notebook can sit with a class to be written in
         without ever being homework.`,
      ],
      [
        "What's the difference between archiving, retracting and deleting?",
        `Archiving puts something away and keeps everything: a notebook leaves the class, a class
         leaves everyone's list, and all the work inside stays exactly as it was. You can bring
         either back. <b>Retract from students</b>, in a published notebook's <b>…</b> menu, turns
         it back into a draft: students stop seeing it and its assignments, and every answer and
         grade is kept for when you publish it again. A published notebook has to be retracted
         before it can be deleted. Deleting shows how many students have written in it and how
         many assignments and grades go with it, and asks you to type the notebook's name. It then
         waits in <b>Recently deleted</b> at the bottom of the class's Notebooks tab for 30 days,
         where <b>Restore</b> brings it all back, before it's erased for good. Deleting a class
         asks you to type its name and can't be undone.`,
      ],
      [
        "Can I print pages, or get them out as a PDF?",
        `Yes. <b>Print or download</b> (the printer button, or Ctrl/⌘+P) lets you pick this page,
         the pages you've selected, all of them, or a range like 1-3, 5, then print them, download a
         PDF or save it to Google Drive. Pages come out as they look on screen, with the writing,
         typed answers and ticks on them, or turn that off to print them as handed out. Students
         can do the same, unless you've chosen <b>Stop students printing and downloading</b> in a
         class notebook's ⋯ menu. That hides the button, but it can't stop a screenshot.`,
      ],
      [
        "Can students see a notebook I'm still building?",
        `No. A notebook is a draft until you press <b>Publish to students</b>, and a draft is yours
         alone — it isn't listed in the class, can't be opened by a link, and can't be set as an
         assignment. Publish it when it's ready and the class gets it.`,
      ],
      [
        "Can I reorganize pages after students have started?",
        `Yes. Pages carry a permanent identity, so renaming, regrouping and reordering them
         doesn't disturb work already written on them. Inserting a page inside a section keeps
         it in that section.`,
      ],
    ])}

    ${group("Assigning and grading", [
      [
        "How do I set work?",
        `Publish the notebook to the class first, then create an assignment over it: choose which
         of its pages the task covers and set a due date. From inside a notebook, <b>New assignment</b>
         on its <b>Assignments</b> tab starts one with that notebook and the page you're on already
         chosen. Those pages are the ones that come back to you to be graded. A student who joins later is caught up automatically, and you're
         asked which past assignments should apply to them.`,
      ],
      [
        "Can I post an assignment to Google Classroom?",
        `Yes, when the class came from Classroom \u2014 import it with <b>New class</b> and the
         link is made for you. Creating an assignment then offers <b>Also post to Google
         Classroom</b>: it appears in that course with your due date and a link that takes each
         student straight to the pages. Google asks your permission the first time, and saving
         a draft posts nothing.`,
      ],
      [
        "Do grades go back to Google Classroom?",
        `For an assignment you posted from here, yes: returning the work sends the grade to your
         Classroom gradebook. Only an assignment Notesanity posted can take a grade \u2014 Google
         doesn't let one app change another's \u2014 so one you made in Classroom by hand can't.
         Points and complete/incomplete go across as numbers. Classroom only takes numbers, so a
         letter grade goes out of 100 as A 95, B 85, C 75, D 65, F 59 — the same values your
         averages use here. If the work was never turned in on Classroom, the grade
         waits in your Classroom gradebook until you return it there.`,
      ],
      [
        "When a student hands in, is it turned in on Google Classroom too?",
        `Yes, for an assignment you posted from here. Handing in turns it in on Classroom as well,
         with a link to the student's work in Notesanity attached, so <b>Student work</b> in Classroom
         has something to open. Taking it back reclaims it there. The first time, Google asks the
         student's permission; if they decline, or the school's Google admin blocks it, it's handed in
         here only, and a <b>Turn in on Classroom</b> button stays on the assignment to try again.`,
      ],
      [
        "How do I grade?",
        `Open the assignment. Your roster is on the left — pick a student, then a page — and you
         write on their page in your own layer, so your marks and their work never mix. Add a
         comment, set a grade, and return it.`,
      ],
      [
        "Can I see what everyone is doing during class?",
        `Yes. <b>Live</b>, on a published class notebook or on an assignment, shows every student's
         page as they work — the page they last wrote on, refreshed every few seconds, with
         anyone active in the last half minute marked <b>Writing now</b>. It follows what students
         write, not what they're looking at, so someone reading shows the last page they wrote on.
         Only the class's teachers can open it.`,
      ],
      [
        "Can Notesanity check answers for me?",
        `For typed answers, dropdowns and checkboxes, yes. Give the box an answer key in its settings
         in the editor, then open the assignment and choose <b>Check by question</b>: each question's
         answers are gathered together, already marked by the key, and you can overrule any of them.
         Handwritten answers and longer responses are yours to judge — they're shown so you can
         mark them, but nothing reads handwriting. Students never see a key.`,
      ],
      [
        "How do scores against the key become grades?",
        `The grade panel shows a student's score and offers it as their grade, or <b>Make grades from
         scores</b> in <b>Check by question</b> grades the whole class, as points or a letter. Work
         you've already graded or returned is left alone unless you choose to replace it, and so is
         anyone with an answer still to check or nothing answered at all.`,
      ],
      [
        "Can one student have a different due date?",
        `Yes. While grading, choose <b>Give an extension</b> under that student's grade and set their
         date. Only they see it, and your gradebook won't show their work as missing until it passes.
         <b>Use the class date</b> puts them back on everyone else's.`,
      ],
      [
        "Can I undo a mistake I made writing on a notebook?",
        `Yes — the undo and redo buttons in the toolbar work while you're annotating a notebook
         (not just while grading), and go back through everything you've drawn since you opened
         the page.`,
      ],
      [
        "I changed my mind about something I wrote on a published notebook. Can I undo it?",
        `If you haven't sent it yet, yes — open the notebook's \u2022\u2022\u2022 menu and choose
         <b>Discard unsent writing</b>. It throws away everything you've written since the last
         update and puts every page back to what your students already have. Nothing already sent
         to them is touched.`,
      ],
      [
        "Can a student change work after handing it in?",
        `No. Handing in freezes the pages, and they stay frozen after grading, so nothing can be
         altered after it's been graded. You can reopen a piece if a student needs another go —
         the grade you already gave is kept.`,
      ],
      [
        "What does a returned grade look like to me?",
        `Once returned, the grade panel becomes a record rather than a form: the save buttons are
         hidden and the fields are locked. Reopening it puts it back in play.`,
      ],
    ])}

    ${group("Students' own notebooks", [
      [
        "Can students make their own notebooks?",
        `Yes, two kinds. A <b>personal</b> notebook sits outside every class and nobody else can
         see it. A notebook made <b>inside a class</b> sits alongside the coursework and the
         teacher of that class can read it.`,
      ],
      [
        "What can a teacher do with a student's own notebook?",
        `Read it — and write on any page the student has opened to them. Nothing else: a teacher
         can't change what the student wrote, add pages, or set the notebook as an assignment,
         and classmates can't see it at all.`,
      ],
      [
        "How do I let my teacher write on a page?",
        `Open your notebook and choose <b>Let your teacher write</b> at the top, then tick the
         pages you want. Their writing goes on top of yours in their own color, they can't change
         what you wrote, and unticking a page closes it again.`,
      ],
      [
        "Can students name and organize their own pages?",
        `In their own notebooks, yes: pages can be renamed and grouped into sections. In a
         notebook their teacher built, the pages belong to the teacher.`,
      ],
    ])}

    ${group("Writing and drawing", [
      [
        "Where are the pen colors and sizes?",
        `They open as soon as you pick the pen, and close when you start writing. To get them back,
         tap the pen again or the small <b>▾</b> beside it. The highlighter, text, stamp and shape tools
         work the same way. Each tool remembers its own color and size on your device, so
         switching to the highlighter and back leaves the pen as you set it. <b>Select</b> puts the pen down so you can
         move and change what's on the page.`,
      ],
      [
        "Does it work with a stylus?",
        `It's built for one. Ink is pressure-sensitive, and a hand resting on the screen won't
         draw while a stylus is in use. A finger scrolls the page unless you turn on
         <b>View</b> &rarr; <b>Draw with my finger</b> (on a phone it's under <b>More</b>).`,
      ],
      [
        "What does the highlighter do differently?",
        `If it recognizes that you're highlighting along a line of text it snaps the stroke
         straight, so a highlight looks deliberate rather than hand-wobbled.`,
      ],
      [
        "How do I recolor, copy or delete something I wrote?",
        `Right-click it, or press and hold it with a finger, and a menu offers its color, a copy and
         <b>Delete</b>, and tells you when it was written. With <b>Select</b> you can also tap it to
         select it and use the <b>…</b> button, or the Delete key. The pen never opens the menu, and
         neither does a finger while <b>Draw with my finger</b> is on: then a held finger is drawing.`,
      ],
      [
        "How do I open a link on a page?",
        `Tap it with <b>Select</b>, the pen or the highlighter, and it opens in a new tab. With
         the pen, a tap opens the link and a stroke that starts on it still writes, so you can
         underline linked words. The text, stamp and eraser tools do their own job where you tap.`,
      ],
      [
        "What's the difference between the two erasers?",
        `Pick the eraser and both are offered; tap it again, or its <b>▾</b>, to change later. <b>Whole strokes</b> removes a stroke wherever
         you touch it — fastest for clearing a mistake. <b>Part of a stroke</b> erases only where you drag, for fixing one letter
         without redrawing the word.`,
      ],
      [
        "What happens if the Wi-Fi drops?",
        `Work is written to the device first and sent to the server behind it, retrying until it
         lands. A dropped connection mid-lesson doesn't lose the page; it syncs when the network
         returns. The toolbar tells you which state you're in.`,
      ],
    ])}

    ${group("Accounts and data", [
      [
        "How do I manage my school's settings and people?",
        `From the <b>Admin</b> page, if you're a school admin — it's in the navigation once you
         have admin rights. It covers your approved sign-in domains, everyone at your school,
         your sign-in email delivery, and a read-only look at your school's notebooks,
         assignments and grades. It only shows your own school — an admin can't see another
         school's people or work. You can add your own domain and its subdomains (like
         students.yourschool.org); a domain that isn't, or that another school already uses, is
         added by us, so nobody can claim a school's addresses.`,
      ],
      [
        "How do I read the gradebook?",
        `Students go down the left, surname first, and each assignment is a column across, newest
         first, with its date, title and maximum score. A yellow cell has been handed in and is
         waiting for a grade, a red one is past due with nothing handed in, and a red number is
         under 60%. <b>Average</b> is points earned out of points possible on graded work —
         complete counts as full marks and incomplete as none, and a letter grade counts out of
         100 as A 95, B 85, C 75, D 65, F 59. Students see their own total worked out the same
         way, from grades you've returned. Click
         any cell to open that student's work on that assignment, or <b>Download CSV</b> for a
         spreadsheet.`,
      ],
      [
        "Can I set up everyone's accounts before they sign in?",
        `Yes. On the <b>Admin</b> page, <b>People</b> &rarr; <b>Import from CSV</b> takes a spreadsheet
         with email, name and role (teacher or student). You see what it would do — who's added, whose
         role changes, who's skipped and why — before anything changes. Someone on your roster keeps the
         role you gave them whichever button they pick at sign-in, which matters most when staff and
         students share one email domain: teachers on your roster come straight in, and anyone else who
         picks Teacher waits for you to confirm them. Addresses that belong to another school are never imported.`,
      ],
      [
        "A teacher says they're waiting to be confirmed. What do I do?",
        `Open the <b>Admin</b> page. They're at the top of <b>People</b>, marked <b>Asked to be a
         teacher</b>; choose <b>Teacher</b> or <b>Student</b> beside their name. This only happens when
         your staff and students share one email domain, because then the address can't show which
         they are. We email your admins when someone is waiting, and the teacher once you've said yes.
         If your staff have a domain of their own, set it under <b>My School</b> and they won't wait.`,
      ],
      [
        "Someone has left our school. How do I stop them signing in?",
        `On the <b>Admin</b> page, under <b>People</b>, choose <b>Block</b> beside their name. They're signed
         out everywhere right away and can't get back in with Google, a sign-in link or a password.
         Their classes, notebooks and work stay as they are, and <b>Unblock</b> lets them back in. Do this
         as well as closing their school Google account, which doesn't sign them out of Notesanity.`,
      ],
      [
        "Is there a limit on how many notebooks I can make?",
        `Not during the beta. When paid plans arrive, the Free plan will allow five class notebooks
         at a time and 35 students in each class — archived notebooks don't count, nothing is ever
         deleted, and you'll have a full semester's notice first. Pro has no limit on either. See <a href="/pricing">pricing</a> for what's coming.`,
      ],
      [
        "Who can see a student's work?",
        `The student, the teachers of the class it belongs to, and any parent or guardian the school
         has linked to that student with a family code — who can look but not change anything. Not
         other students. Personal notebooks are visible only to the student who made them, and aren't
         shown to families.`,
      ],
      [
        "Can we export our work?",
        `Any notebook's pages can be downloaded as a PDF from inside it. If you need a bulk export of a whole
         school's data, email <a href="mailto:support@notesanity.com">support@notesanity.com</a>
         and we'll arrange it.`,
      ],
      [
        "How do we delete an account or a school's data?",
        `Email <a href="mailto:support@notesanity.com">support@notesanity.com</a> from a school
         address. See the <a href="/privacy">privacy notice</a> for what we hold and how long.`,
      ],
    ])}

    <div class="card" style="margin-top:32px;background:var(--mint)">
      <h3>Still stuck?</h3>
      <p style="margin-bottom:0">
        Email <a href="mailto:support@notesanity.com">support@notesanity.com</a>. We're a small
        team and we answer our own support, so tell us what you were doing and what happened.
        If something looks broken platform-wide, <a href="/status">the status page</a> is checked
        live rather than updated by hand.
      </p>
    </div>
  </div>
</section>`;
