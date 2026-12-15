import "retouche-dev/instrument";
import { createRoot } from "react-dom/client";
import { Retouche } from "retouche-dev";
import config from "../retouche.config.ts";

const container = document.body.appendChild(document.createElement("div"));
createRoot(container).render(<Retouche config={config} />);
