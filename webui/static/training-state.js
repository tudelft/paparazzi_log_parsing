// What the Training page knows: shared by the other training-*.js files.
const $ = id => document.getElementById(id);
const fmt = t => t ? Times.dateTime(t, {seconds: true, label: true}) : '';
let me, trainings = [], types = [], people = [], brieferIds = [], query = '', selected = 0, detail, editingId = null, lastResult = null, quizStep = 0, passUser = 0, editTab = 'training', passCount = null, passCountFor = 0, practice = false;
// Editor state: the selected question (-1: a new one), the question filter, and which training/question the forms hold.
let editQ = 0, qFilter = '', detailsFor = 0, questionFor = null, detailsDirty = false, questionDirty = false;
