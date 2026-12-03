import React from "react";
import ReactDOM from "react-dom/client";
import "./textlayer.css";
import "./fonts.css";
import "./styles.css";
import App from "./App";
import { blockStrayDrops } from "./filedrop";

blockStrayDrops(); // a file dropped outside a drop area must not replace the app

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
