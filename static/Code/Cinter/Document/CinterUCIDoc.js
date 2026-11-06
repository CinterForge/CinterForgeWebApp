/*
CinterUCIDoc - Operations for storing and manipulating UCI Documents
*/

var gCurrentUCIDocID = 1000

UCIDocument = function () {
    this.id = String(gCurrentUCIDocID++)
    this.init(uci_data);
};
UCIDocument.prototype = {

    constructor: UCIDocument,

    init: function (uci_data) {
        this.uci_data = uci_data
        this.title = "Untitled Document"
    },

    /*
    Serialization
    */

    FromUCIDoc: function (docToCopy) {
        this.uci_data = docToCopy.uci_data.Copy()
        this.title = docToCopy.title
    },

    Copy: function () {
        var newDoc = new UCIDocument()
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

UCIDocument.New = function (commandDict) {
    var newDoc = new UCIDocument()
    newDoc.title = commandDict["title"]
    newDoc.uci_data = new UCIData()
    newDoc.uci_data.Deserialize(commandDict["uci_data_string"])

    gCinter.loadedUCIDocs[newDoc.id] = newDoc

    var notificationDict = {}
    notificationDict["name"] = "New UCI Document"
    notificationDict["doc_id"] = newDoc.id
    notificationDict["title"] = commandDict["title"]
    notificationDict["uci_data_string"] = commandDict["uci_data_string"]
    gCinter.HandleNotification(notificationDict)

    return false
}

UCIDocument.Open = function (app, commandDict) {
    //Create doc, load data, add to global list
    return false
}

UCIDocument.Close = function (app, commandDict) {
    //Cleanup doc, remove from global list
    return false
}

UCIDocument.Save = function (app, commandDict) {
    //Save state to "disk"      
    return false
}

UCIDocument.SaveAs = function (app, commandDict) {
    //Save state to "disk" as new file
    return false
}

UCIDocument.ExportCurrentUCIDoc = function (app, commandDict) {
    //Export Card in desired format    
    return false
}
UCIDocument.Import = function (app, commandDict) {
    //Create doc
    //Parse and load state from desired format    
    //Add to Card Collection
    return false
}
UCIDocument.HandleEvent = function (event) {
}
UCIDocument.HandleCommand = function (app, commandDict) {
    if (commandDict.name == "New") {
        return UCIDocument.New(app, commandDict)
    } else if (commandDict.name == "Open") {
        return UCIDocument.Open(app, commandDict)
    } else if (commandDict.name == "Close") {
        return UCIDocument.Close(app, commandDict)
    } else if (commandDict.name == "Save") {
        return UCIDocument.Save(app, commandDict)
    } else if (commandDict.name == "SaveAs") {
        return UCIDocument.SaveAs(app, commandDict)
    } else if (commandDict.name == "Export") {
        return UCIDocument.Export(app, commandDict)
    } else if (commandDict.name == "Import") {
        return UCIDocument.Import(app, commandDict)
    } else {
        console.log("UCIDocument HandleCommand " + commandDict.name)
    }

    return false
}