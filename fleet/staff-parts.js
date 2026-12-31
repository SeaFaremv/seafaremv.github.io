// The owner switches off the parts of Staff the company doesn't use, or Staff
// as a whole. What is off shows nowhere in the app; nothing is deleted.
// The switches come with the settings of the boat (server.js, staff-rules.js).
const STAFF_PARTS = {
  crew: ['Captain and crew on trips', 'Who sails each trip, and reminders when somebody is missing'],
  roster: ['Duty roster', 'Who is on which trip in a week'],
  days: ['Work days', 'Who works, who is off, sick days and extra hours'],
  leave: ['Leave', 'Staff ask for leave and you approve it'],
  pay: ['Salaries', 'Salaries and payslips'],
  papers: ['Staff papers', 'ID cards, licences and medical checks'],
};
// Without a part: whether Staff is on at all. A server from before this sends nothing: all is on.
function staffOn(part){
  const p = (state.settings || {}).staffParts || {};
  return p.all !== false && (!part || (p[part] !== false && (part !== 'roster' || p.crew !== false)));
}
const workOn = () => ['roster', 'days', 'leave'].some(staffOn); // anything to see in My work
const staffOffNote = () => `<h2>${t('Staff')}</h2>${sfEmpty(t(state.role === 'owner' ? 'This is switched off. You can switch it on in Settings, Staff.' : 'This is switched off by the boat owner.'))}`;
const ifStaff = (part, screen) => (...a) => staffOn(part) ? screen(...a) : staffOffNote();
// The page with what is the same for everybody has only what is on.
const staffRulesName = () => staffOn('leave') ? staffOn('days') ? 'Leave and extra hours' : 'Leave days' : staffOn('days') ? 'Extra hours' : '';

const staffSwitches = createArea({
  tab: 'settings',
  root: () => document.getElementById('settings-body') || document.createElement('div'),
  isOpen: () => state.entryMode === 'internal' && state.tab === 'settings' && state.settingsTab === 'staffparts',
  source: () => staffPath('/parts'),
  screens: { '': staffSwitchScreen },
  on: {
    part: async (key, b) => {
      const on = b.getAttribute('aria-checked') !== 'true';
      if(key === 'all' && !on && !(await staffSwitches.ask('Switch off Staff?', t('Staff, roster, leave, salaries and papers disappear from the app, and trips show no captain or crew. Trips and bookings go on as usual.\n\nNothing is deleted. People who sign in now can still sign in and work on their boat.'), 'Yes, switch off', 'No, keep it on'))) return;
      const r = await staffSwitches.send('PUT', staffPath('/parts'), { [key]: on }, { button: b, say: on ? 'Switched on' : 'Switched off' });
      if(r){
        state.settings = { ...state.settings, staffParts: r.parts };
        if(key === 'all' && !on) forgetGear();
        crewChanged(); setupArea.stale(); work.stale(); fleet.loadedAt = 0;
        renderSettings(); renderTabs();
      } else staffSwitches.draw();
    },
  },
});
function staffSwitchScreen(data){
  const p = data.parts;
  const row = (key, [name, more], on, off) => `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${on}" ${off ? 'disabled' : arDo('part', key)}><div><b>${t(name)}</b><small>${t(more)}</small></div><i></i></button>`;
  return `${sfList([row('all', ['Staff', p.all ? 'On: the app shows your staff' : 'Off: the app shows no staff at all'], p.all)])}
    ${p.all ? `${sfGroup(t('Parts of Staff'))}${sfList(Object.entries(STAFF_PARTS).map(([k, words]) => k === 'roster' && !p.crew ? row(k, [words[0], 'Needs captain and crew on trips'], false, true) : row(k, words, p[k])))}` : ''}
    <p class="fl-hint" style="margin:0 0 14px;">${t(p.all ? 'What is off is hidden for you, your managers and your staff, on all boats. Nothing is deleted: switch it on again and everything is back.' : 'Trips and bookings go on without staff. Nothing is deleted: switch it on again and everybody is back.')}</p>`;
}
