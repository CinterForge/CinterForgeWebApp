/*
CinterCNTLDoc - Operations for storing and manipulating Control Cards
*/

var gCurrentCNTLDocID = 1000
CNTLDocument = function () {
    this.id = String(gCurrentCNTLDocID++)
    this.init();
};

CNTLDocument.prototype = {

    constructor: CNTLDocument,

    init: function (uci_data) {
        this.uci_data = uci_data
        this.title = "Untitled Document"
    },

    /*
    Serialization
    */

    FromCNTLDoc: function (docToCopy) {
        this.uci_data = docToCopy.uci_data.Copy()
        this.title = docToCopy.title
    },

    Copy: function () {
        var newDoc = new CNTLDocument()
        newDoc.FromCNTLDoc(this)
        newDoc.title = this.title
        return newDoc
    },

    Serialize: function () {
        var uci_data_string = this.uci_data.Serialize()
        var document_data_object = {}
        document_data_object["uci_data_string"] = uci_data_string
        document_data_object["title"] = this.title
        return JSON.stringify(document_data_object)
    },

    Deserialize: function (serializationData) {
        var document_data_object = JSON.parse(serializationData)
        this.uci_data = new UCIData()
        this.uci_data.Deserialize(document_data_object["uci_data_string"])
        this.title = document_data_object["title"]
    }
}

/*
 Static Global File Operations
*/

CNTLDocument.New = function (app, commandDict) {
    var newDoc = new CNTLDocument()
    newDoc.title = commandDict["title"]
    newDoc.uci_data = new UCIData()
    newDoc.uci_data.Deserialize(commandDict["uci_data_string"])

    app.loadedCNTLDocs[newDoc.id] = newDoc

    var notificationDict = {}
    notificationDict["name"] = "New CNTL Document"
    notificationDict["doc_id"] = newDoc.id
    notificationDict["title"] = commandDict["title"]
    notificationDict["uci_data_string"] = commandDict["uci_data_string"]
    app.HandleNotification(notificationDict)

    return false
}

CNTLDocument.Open = function (app, commandDict) {
    //Create doc, load data, add to global list
    return true
}

CNTLDocument.Close = function (app, commandDict) {
    //Cleanup doc, remove from global list
    return false
}

CNTLDocument.Save = function (app, commandDict) {
    //Save state to "disk"      
    return false
}

CNTLDocument.SaveAs = function (app, commandDict) {
    //Save state to "disk" as new file
    return false
}

CNTLDocument.ExportCurrentCNTLDoc = function (app, commandDict) {
    //Export Card in desired format    
    return false
}
CNTLDocument.Import = function (app, commandDict) {
    //Create doc
    //Parse and load state from desired format    
    //Add to Card Collection
    return false
}

/*
    Command Dispatch
*/

CNTLDocument.HandleEvent = function (event) {
}

CNTLDocument.HandleCommand = function (app, commandDict) {
    if (commandDict.name == "New") {
        return CNTLDocument.New(app, commandDict)
    } else if (commandDict.name == "Open") {
        return CNTLDocument.Open(app, commandDict)
    } else if (commandDict.name == "Close") {
        return CNTLDocument.Close(app, commandDict)
    } else if (commandDict.name == "Save") {
        return CNTLDocument.Save(app, commandDict)
    } else if (commandDict.name == "SaveAs") {
        return CNTLDocument.SaveAs(app, commandDict)
    } else if (commandDict.name == "Export") {
        return CNTLDocument.Export(app, commandDict)
    } else if (commandDict.name == "Import") {
        return CNTLDocument.Import(app, commandDict)
    } else {
        console.log("CNTLDocument HandleCommand " + commandDict.name)
    }

    return false
}