import "@fontsource-variable/hanken-grotesk";
import "@fontsource-variable/geist-mono";
import "pdfjs-dist/web/pdf_viewer.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
