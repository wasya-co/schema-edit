import React, { useEffect, useMemo, useState } from "react"
import Ajv2020 from "ajv/dist/2020.js"
import addFormats from "ajv-formats"
import yaml from "js-yaml"
import defaultSchema from "../schemas/d10-nodes.json"

const bundledSchemas = Object.entries(import.meta.glob("../schemas/*.json", { eager: true, import: "default" }))
  .map(([path, schema]) => ({ name: path.split("/").pop(), schema }))
  .sort((a, b) => a.name.localeCompare(b.name))

function containsIncludedDefault(schema = {}) {
  return Object.values(schema.properties || {}).some(child =>
    child?.default === "" ||
    child?.default === false ||
    ((child?.type === "object" || child?.properties) && containsIncludedDefault(child))
  )
}

function defaultFor(schema = {}) {
  if (schema.const !== undefined) return schema.const
  if (schema.default !== undefined) return schema.default
  if (schema.enum?.length) return schema.enum[0]
  if (schema.oneOf?.length) return defaultFor(schema.oneOf[0])
  if (schema.anyOf?.length) return defaultFor(schema.anyOf[0])
  if (schema.type === "object" || schema.properties) {
    const value = {}
    const required = schema.required || []
    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      // Required properties are included, along with optional properties that have a fixed value,
      // an empty-string default, or a false default. An optional object is included when it
      // contains one of those defaulted properties, so nested defaults such as
      // fields.field_class_name are written into new entries.
      const nestedDefault = (childSchema?.type === "object" || childSchema?.properties) && containsIncludedDefault(childSchema)
      const includeOptional = childSchema?.const !== undefined || childSchema?.default === "" || childSchema?.default === false || nestedDefault
      if (required.includes(key) || includeOptional) value[key] = defaultFor(childSchema)
    }
    return value
  }
  if (schema.type === "array") return []
  if (schema.type === "boolean") return false
  if (schema.type === "number" || schema.type === "integer") return schema.minimum ?? 0
  return ""
}

function branchLabel(schema, index) {
  const constValue = schema?.properties?.type?.const
  if (constValue !== undefined) return constValue
  return schema.title || `Option ${index + 1}`
}

function validatesAgainst(schema, value) {
  try {
    const ajv = new Ajv2020({ strict: false })
    addFormats(ajv)
    return ajv.compile(schema)(value)
  } catch {
    return false
  }
}

function choiceIndex(choices, value) {
  const byDiscriminator = choices.findIndex(s => {
    const discriminator = s.properties?.type?.const
    return discriminator !== undefined && value && typeof value === "object" && discriminator === value.type
  })
  if (byDiscriminator >= 0) return byDiscriminator
  if (value !== undefined) {
    const byValidation = choices.findIndex(s => validatesAgainst(s, value))
    if (byValidation >= 0) return byValidation
  }
  return 0
}

function Field({ schema = {}, value, onChange, name, path = "", hideTitle = false }) {
  const label = name || "Value"
  const id = `field-${path.replace(/[^a-zA-Z0-9_-]/g, "-") || "root"}`

  if (schema.const !== undefined) {
    return <div className="field">{!hideTitle && <label>{label}</label>}<div className="fixed-value">{String(schema.const)}</div></div>
  }

  if (schema.oneOf || schema.anyOf) {
    const choices = schema.oneOf || schema.anyOf
    const currentIndex = choiceIndex(choices, value)
    return <div className="field">
      {!hideTitle && <label htmlFor={id}>{label}</label>}
      <select id={id} aria-label={hideTitle ? label : undefined} value={currentIndex} onChange={e => onChange(defaultFor(choices[Number(e.target.value)]))}>
        {choices.map((choice, i) => <option value={i} key={i}>{branchLabel(choice, i)}</option>)}
      </select>
      <div className="nested"><Field schema={choices[currentIndex]} value={value ?? defaultFor(choices[currentIndex])} onChange={onChange} name={branchLabel(choices[currentIndex], currentIndex)} path={`${path}.choice`} hideTitle /></div>
    </div>
  }

  if (schema.type === "object" || schema.properties) {
    const objectValue = value && typeof value === "object" && !Array.isArray(value) ? value : {}
    const properties = schema.properties || {}
    const keys = Object.keys(properties)
    return <fieldset className="object-field">
      {!hideTitle && <legend>{label}</legend>}
      {keys.map(key => {
        const childSchema = properties[key]
        if (key === "type" && childSchema?.const !== undefined) return null
        const present = Object.prototype.hasOwnProperty.call(objectValue, key)
        if (!present && !(schema.required || []).includes(key)) return <div className="optional-row" key={key}>
          <span>{key} <small>(optional)</small></span>
          <button type="button" className="small" onClick={() => onChange({ ...objectValue, [key]: defaultFor(childSchema) })}>Add</button>
        </div>
        return <Field key={key} schema={childSchema} value={objectValue[key] ?? (childSchema.type === "boolean" ? false : undefined)} name={key} path={`${path}.${key}`} onChange={next => onChange({ ...objectValue, [key]: next })} />
      })}
      {schema.additionalProperties === true && <p className="hint">Additional properties are allowed by this schema but are not edited by this form.</p>}
    </fieldset>
  }

  if (schema.type === "array") {
    const arrayValue = Array.isArray(value) ? value : []
    return <fieldset className="object-field">
      <legend>{label}</legend>
      {arrayValue.map((item, index) => <div className="array-item" key={index}>
        <div className="array-heading"><strong>Item {index + 1}</strong><button type="button" className="danger small" onClick={() => onChange(arrayValue.filter((_, i) => i !== index))}>Remove</button></div>
        <Field schema={schema.items || {}} value={item} name={`Item ${index + 1}`} path={`${path}.${index}`} onChange={next => onChange(arrayValue.map((v, i) => i === index ? next : v))} hideTitle />
      </div>)}
      <button type="button" onClick={() => onChange([...arrayValue, defaultFor(schema.items || {})])}>Add item</button>
    </fieldset>
  }

  if (schema.enum) return <div className="field">
    {!hideTitle && <label htmlFor={id}>{label}</label>}
    <select id={id} aria-label={hideTitle ? label : undefined} value={value ?? schema.enum[0]} onChange={e => onChange(schema.enum.find(v => String(v) === e.target.value))}>
      {schema.enum.map((option, i) => <option key={i} value={option}>{String(option)}</option>)}
    </select>
  </div>

  if (schema.type === "boolean") return <div className="field checkbox-field">
    <label><input type="checkbox" checked={Boolean(value)} onChange={e => onChange(e.target.checked)} aria-label={hideTitle ? label : undefined} /> {!hideTitle && label}</label>
  </div>

  const numeric = schema.type === "number" || schema.type === "integer"
  const multiline = schema.format === "textarea" || (schema.type === "string" && (schema.maxLength > 180 || name === "value"))
  return <div className="field">
    {!hideTitle && <label htmlFor={id}>{label}</label>}
    {multiline
      ? <textarea id={id} aria-label={hideTitle ? label : undefined} value={value ?? ""} required={(schema.required || []).includes(name)} rows={5} onChange={e => onChange(e.target.value)} />
      : <input id={id} aria-label={hideTitle ? label : undefined} type={numeric ? "number" : "text"} value={value ?? ""} min={schema.minimum} max={schema.maximum} onChange={e => onChange(numeric ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)} />}
    {schema.description && <small className="hint">{schema.description}</small>}
  </div>
}

export default function App() {
  const [schema, setSchema] = useState(defaultSchema)
  const [schemaText, setSchemaText] = useState(JSON.stringify(defaultSchema, null, 2))
  const [document, setDocument] = useState(() => defaultFor(defaultSchema))
  const [schemaError, setSchemaError] = useState("")
  const [documentError, setDocumentError] = useState("")
  const [documentName, setDocumentName] = useState("document.yml")
  const [loadedDocumentName, setLoadedDocumentName] = useState("")
  const [showSchema, setShowSchema] = useState(false)
  const [activeSchemaName, setActiveSchemaName] = useState("schema-node.json")
  const [darkTheme, setDarkTheme] = useState(() => window.document.documentElement.dataset.theme === "dark")

  useEffect(() => {
    const theme = darkTheme ? "dark" : "light"
    window.document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem("theme", theme)
    } catch {
      // Storage can be unavailable; the theme still applies for this visit.
    }
  }, [darkTheme])

  const validation = useMemo(() => {
    if (!schema) return { valid: false, errors: [] }
    try {
      const ajv = new Ajv2020({ allErrors: true, strict: false })
      addFormats(ajv)
      const validate = ajv.compile(schema)
      const valid = validate(document)
      return { valid, errors: validate.errors || [] }
    } catch (error) {
      return { valid: false, errors: [{ message: `Schema error: ${error.message}` }] }
    }
  }, [schema, document])

  function loadSchema(text, name = "") {
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== "object") throw new Error("Schema must be a JSON object.")
      setActiveSchemaName(name)
      setSchema(parsed)
      setSchemaText(JSON.stringify(parsed, null, 2))
      setDocument(defaultFor(parsed))
      setDocumentName("document.yml")
      setLoadedDocumentName("")
      setDocumentError("")
      setSchemaError("")
    } catch (error) {
      setSchemaError(error.message)
    }
  }

  function updateSchemaText(text) {
    setSchemaText(text)
    try {
      const parsed = JSON.parse(text)
      const ajv = new Ajv2020({ strict: false })
      ajv.compile(parsed)
      setSchema(parsed)
      setActiveSchemaName("")
      setSchemaError("")
      setDocument(current => {
        try {
          const validate = ajv.compile(parsed)
          return validate(current) ? current : defaultFor(parsed)
        } catch { return defaultFor(parsed) }
      })
    } catch (error) {
      setSchemaError(error.message)
    }
  }

  function uploadSchema(event) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => loadSchema(String(reader.result), file.name)
    reader.readAsText(file)
    event.target.value = ""
  }

  function loadDocument(text, fileName) {
    try {
      const documents = yaml.loadAll(text, { schema: yaml.JSON_SCHEMA })
      if (documents.length === 0 || documents.every(item => item === undefined || item === null)) {
        throw new Error("The uploaded YAML file is empty.")
      }
      if (documents.length > 1) {
        throw new Error("The uploaded file contains more than one YAML document. Upload a file with a single document.")
      }
      setDocument(documents[0])
      setDocumentName(fileName || "document.yml")
      setLoadedDocumentName(fileName || "document.yml")
      setDocumentError("")
    } catch (error) {
      setDocumentError(`Could not load the YAML document: ${error.message}`)
    }
  }

  function uploadDocument(event) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => loadDocument(String(reader.result), file.name)
    reader.onerror = () => setDocumentError("Could not read the uploaded file.")
    reader.readAsText(file)
    event.target.value = ""
  }

  function download() {
    const blob = new Blob([yaml.dump(document, { noRefs: true, lineWidth: -1, noCompatMode: true })], { type: "text/yaml;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = Object.assign(window.document.createElement("a"), { href: url, download: documentName })
    link.click()
    URL.revokeObjectURL(url)
  }

  return <main className="app">
    <header>
      <div>
        <p className="tagline">SchemaEdit</p>
        {/* <h1>SchemaEdit</h1> */}
        {/* <p className="subtitle">Build a YAML document from a JSON Schema, or upload an existing YAML document to modify it.</p> */}
      </div>
      <div className="header-actions">
        <button className="secondary theme-toggle" type="button" aria-pressed={darkTheme} onClick={() => setDarkTheme(v => !v)}>
          {darkTheme ? "Light theme" : "Dark theme"}
        </button>
        {/* <button className="secondary" onClick={() => setShowSchema(v => !v)}>{showSchema ? "Hide schema" : "Edit schema"}</button> */}
      </div>
    </header>

    <section className="panel schema-upload">
      <div>
        <h2>Json Schema</h2>
        <p>Upload a JSON Schema file, or load one from schemas/ .</p>
      </div>
      <div className="schema-actions">
        <label className="file-button">Upload schema<input type="file" accept=".json,application/json" onChange={uploadSchema} /></label>
        {bundledSchemas.map(({ name, schema: bundled }) => (
          <button
            type="button"
            key={name}
            className={activeSchemaName === name ? "schema-choice active" : "secondary schema-choice"}
            aria-pressed={activeSchemaName === name}
            onClick={() => loadSchema(JSON.stringify(bundled), name)}
          >
            Load {name}
          </button>
        ))}
      </div>
      {schemaError && <p className="error">{schemaError}</p>}
    </section>

    {showSchema && <section className="panel">
      <h2>JSON Schema source</h2>
      <textarea className="schema-editor" spellCheck="false" value={schemaText} onChange={e => updateSchemaText(e.target.value)} />
      <p className="hint">The editor applies valid JSON changes immediately. Invalid or incomplete JSON is not applied.</p>
    </section>}

    <section className="panel builder">
      <div className="section-heading">
        <div>
          {/* <h2>Document content</h2>
          <p>Add and edit entries. Fields are generated from the schema. Upload a YAML document to modify an existing one.</p> */}
          <span className={validation.valid ? "status good" : "status bad"}>{validation.valid ? "Valid document" : "Not valid yet"}</span>
        </div>
        <div className="document-upload">
          <label className="file-button">Upload document
            <input type="file" accept=".yml,.yaml,application/yaml,application/x-yaml,text/yaml,text/x-yaml"
              onChange={uploadDocument} />
          </label>
          {loadedDocumentName && !documentError && <span className="hint">Loaded {loadedDocumentName}. Edit it below, then download YAML to save it.</span>}
        </div>
      </div>

      {documentError && <p className="error">{documentError}</p>}
      <Field schema={schema} value={document} onChange={setDocument} name={schema.title || "Document"} path="document" />
      {!validation.valid && validation.errors.length > 0 && <div className="validation"><strong>Validation</strong><ul>{validation.errors.map((error, i) => <li key={i}>{error.instancePath || "/"}: {error.message}</li>)}</ul></div>}
      <div className="actions"><button onClick={download} disabled={!validation.valid}>Download YAML</button><button className="secondary" onClick={() => { setDocument(defaultFor(schema)); setDocumentName("document.yml"); setLoadedDocumentName(""); setDocumentError("") }}>Reset document</button></div>
      {/* <p className="hint">Download is enabled only when the document passes JSON Schema validation.</p> */}
    </section>
  </main>
}
