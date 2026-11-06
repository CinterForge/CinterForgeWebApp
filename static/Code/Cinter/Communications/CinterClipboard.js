/*

CinterClipboard - Class that handles clipboard

*/

(function () {
    /*
    Expose the clipboard helper namespace on the page-global object.
    This module uses a singleton-style object rather than a constructed class.
    */
    var global = (function () { return this; }).call();
    global.CinterClipboard = {};
})();

/*
----------------------------------------------------------------------------
init
----------------------------------------------------------------------------
Initializes static clipboard helper state.

Fields initialized:
    - textareaId: DOM id for the hidden textarea used during copy
    - containerId: DOM id for the hidden wrapper element
    - container: cached DOM reference for the wrapper
    - textarea: cached DOM reference for the copy textarea

This method is called once at the end of the file to establish default state.
*/
CinterClipboard.init = function () {
    CinterClipboard.textareaId = 'simulate-trello-clipboard';
    CinterClipboard.containerId = CinterClipboard.textareaId + '-container',
        CinterClipboard.container = null;
    CinterClipboard.textarea = null;
}

/*
----------------------------------------------------------------------------
createTextarea
----------------------------------------------------------------------------
Creates or reuses the hidden DOM elements required to perform a legacy
clipboard copy using document.execCommand('copy').

Execution flow:
    1. Look up the hidden container by id.
    2. Create it if it does not already exist.
    3. Make the container visible to the DOM but visually hidden from the user.
    4. Create a fresh textarea.
    5. Insert the current CinterClipboard.value into the textarea.
    6. Focus and select the textarea contents.
    7. Execute the browser copy command.

The container is positioned off-screen/transparent so the copy operation can
occur without affecting visible layout.
*/
CinterClipboard.createTextarea = function () {
    CinterClipboard.container = document.querySelector('#' + CinterClipboard.containerId)
    if (!CinterClipboard.container) {
        CinterClipboard.container = document.createElement('div')
        CinterClipboard.container.id = CinterClipboard.containerId
        CinterClipboard.container.setAttribute('style', [, 'position: fixed;', 'left: 0px;', 'top: 0px;', 'width: 0px;', 'height: 0px;', 'z-index: 100;', 'opacity: 0;'].join(''))
        document.body.appendChild(CinterClipboard.container)
    }

    /*
    Ensure the hidden container is available for the current copy operation.
    */
    CinterClipboard.container.style.display = 'block'

    /*
    Create a fresh textarea for this copy pass. The previous contents are
    discarded by clearing the container innerHTML before append.
    */
    CinterClipboard.textarea = document.createElement('textarea')
    CinterClipboard.textarea.setAttribute('style', [, 'width: 1px;', 'height: 1px;', 'padding: 0px;'].join(''))
    CinterClipboard.textarea.id = CinterClipboard.textareaId
    CinterClipboard.container.innerHTML = ''
    CinterClipboard.container.appendChild(CinterClipboard.textarea)

    /*
    Populate the textarea with the current clipboard value, then focus/select
    it so document.execCommand('copy') copies the selected text.
    */
    CinterClipboard.textarea.appendChild(document.createTextNode(CinterClipboard.value))
    CinterClipboard.textarea.focus()
    CinterClipboard.textarea.select()
    document.execCommand('copy');
    //alert("Clipboard " + CinterClipboard.value);
}

/*
----------------------------------------------------------------------------
killtextarea
----------------------------------------------------------------------------
Hides the clipboard container after the copy operation completes.

The DOM node is retained for reuse rather than removed entirely.
*/
CinterClipboard.killtextarea = function () {
    CinterClipboard.container.style.display = 'none'
}

/*
----------------------------------------------------------------------------
setValue
----------------------------------------------------------------------------
Stores the text value that should be copied during the next clipboard
operation.
*/
CinterClipboard.setValue = function (value) {
    CinterClipboard.value = value;
}

/*
----------------------------------------------------------------------------
CinterCopyTextToClipboard
----------------------------------------------------------------------------
Convenience wrapper that copies the supplied text to the clipboard using the
CinterClipboard singleton workflow.

Execution flow:
    1. Store the requested text value.
    2. Defer textarea creation until the next event turn.
    3. Perform the copy operation.
    4. Hide the textarea/container immediately afterward on a second deferred
       turn.

The nested zero-delay timeouts preserve the original sequencing behavior of the
module.
*/
function CinterCopyTextToClipboard(text) {

    CinterClipboard.setValue(text);
    setTimeout(function () {
        CinterClipboard.createTextarea();

        setTimeout(function () {
            CinterClipboard.killtextarea();
        }, 0)
    }, 0)
}

/*
Initialize clipboard helper defaults immediately when the module loads.
*/
CinterClipboard.init();