import { createRoot } from 'react-dom/client';
import { PetApp } from './PetApp';
import './pet.css';

// THEME: install the shared theme runtime here once theme-custom is merged.
createRoot(document.getElementById('root')!).render(<PetApp />);
