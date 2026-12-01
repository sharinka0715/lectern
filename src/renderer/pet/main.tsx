import { createRoot } from 'react-dom/client';
import { PetApp } from './PetApp';
import './pet.css';
import { installThemeRuntime } from '../theme/runtime';

// The pet's bubbles and panel follow the chosen color scheme, like the main window.
installThemeRuntime();
createRoot(document.getElementById('root')!).render(<PetApp />);
