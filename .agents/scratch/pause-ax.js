// Drives the Mac Ox app through accessibility for the pause and follow-up
// check. Usage: osascript -l JavaScript pause-ax.js ACTION [ARG...]
//   find TEXT          elements whose description, title, identifier, value
//                      or placeholder contains TEXT
//   press NAME         AXPress the first element named NAME exactly
//   menu NAME          open NAME's menu (AXPress) and list its items
//   context NAME       open NAME's context menu (AXShowMenu) and list items
//   item NAME          press the menu item titled NAME in the open menu
//   focus ID           focus the element with identifier ID
//   type TEXT          type TEXT
//   key CODE [MODS]    press a key code, MODS like "command,shift"
function attribute(element, name) {
    try { return String(element.attributes.byName(name).value()); } catch (_) { return null; }
}

function app() {
    var processes = Application('System Events').processes;
    var apps = processes.whose({name: 'Ox'})();
    for (var i = 0; i < apps.length; i++) {
        if (String(apps[i].file().posixPath()).endsWith('/apple/build/Ox.app')) return processes.byName('Ox');
    }
    throw new Error('Mac Ox is not running');
}

function role(e) {
    try { return e.role(); } catch (_) { return '?'; }
}

function describe(e) {
    var parts = [role(e)];
    ['AXDescription', 'AXTitle', 'AXIdentifier', 'AXValue', 'AXPlaceholderValue', 'AXEnabled'].forEach(function (name) {
        var value = attribute(e, name);
        if (value !== null && value !== '' && value !== undefined) parts.push(name.slice(2) + '=' + JSON.stringify(String(value)).slice(0, 120));
    });
    return parts.join(' ');
}

function named(e, name) {
    return attribute(e, 'AXDescription') === name || attribute(e, 'AXTitle') === name || attribute(e, 'AXIdentifier') === name;
}

function elements(process) {
    return process.windows[0].entireContents();
}

function first(process, name) {
    var all = elements(process);
    for (var i = 0; i < all.length; i++) if (named(all[i], name)) return all[i];
    throw new Error('no element named ' + name);
}

function items(element) {
    var found = [];
    try {
        element.menus().forEach(function (menu) { menu.menuItems().forEach(function (item) { found.push(item); }); });
    } catch (_) {}
    return found;
}

function openMenuItems(process) {
    var found = [];
    elements(process).forEach(function (e) {
        if (role(e) === 'AXMenuItem') found.push(e);
    });
    return found;
}

function run(argv) {
    var process = app();
    var events = Application('System Events');
    var action = argv[0];
    switch (action) {
    case 'find':
        return elements(process).filter(function (e) {
            return describe(e).indexOf(argv[1]) >= 0;
        }).map(describe).join('\n');
    case 'press':
        first(process, argv[1]).actions.byName('AXPress').perform();
        return 'pressed ' + argv[1];
    case 'menu':
    case 'context':
        var element = first(process, argv[1]);
        element.actions.byName(action === 'menu' ? 'AXPress' : 'AXShowMenu').perform();
        delay(0.5);
        var listed = items(element);
        if (!listed.length) listed = openMenuItems(process);
        return listed.map(describe).join('\n');
    case 'item':
        var menus = [];
        elements(process).forEach(function (e) { if (role(e) === 'AXMenu') menus.push(e); });
        for (var m = 0; m < menus.length; m++) {
            var menuItems = menus[m].menuItems();
            for (var j = 0; j < menuItems.length; j++) {
                if (attribute(menuItems[j], 'AXTitle') === argv[1]) {
                    menuItems[j].actions.byName('AXPress').perform();
                    return 'chose ' + argv[1];
                }
            }
        }
        throw new Error('no open menu item ' + argv[1]);
    case 'focus':
        first(process, argv[1]).attributes.byName('AXFocused').value = true;
        return 'focused ' + argv[1];
    case 'type':
        process.frontmost = true;
        events.keystroke(argv[1]);
        return 'typed';
    case 'key':
        process.frontmost = true;
        var using = (argv[2] || '').split(',').filter(Boolean).map(function (m) { return m + ' down'; });
        events.keyCode(Number(argv[1]), {using: using});
        return 'key ' + argv[1];
    }
    throw new Error('unknown action ' + action);
}
