import { AudioRecorder } from './audio-recorder.js';
import { AudioPlayer } from './audio-player.js';

class App {
  constructor() {
    this.video = document.getElementById('videoPreview');
    this.micBtn = document.getElementById('micBtn');
    this.cameraBtn = document.getElementById('cameraBtn');
    this.connectBtn = document.getElementById('connectBtn');
    this.statusBadge = document.getElementById('connectionStatus');
    this.chatMessages = document.getElementById('chatMessages');
    this.messageInput = document.getElementById('messageInput');
    this.sendBtn = document.getElementById('sendBtn');
    this.fileInput = document.getElementById('fileInput');
    this.attachBtn = document.getElementById('attachBtn');
    this.attachmentPreview = document.getElementById('attachmentPreview');
    this.previewImg = document.getElementById('previewImg');
    this.clearAttachmentBtn = document.getElementById('clearAttachmentBtn');
    this.boundingBoxCanvas = document.getElementById('boundingBoxCanvas');

    this.pendingAttachment = null;

    this.ws = null;
    this.audioRecorder = null;

    this.audioPlayer = new AudioPlayer((isPlaying) => this.handlePlaybackStateChange(isPlaying));
    this.stream = null;

    this.isConnected = false;
    this.isMicOn = false;
    this.isCameraOn = false;
    this.isAgentSpeaking = false;
    this.isSending = false;
    this.lastUserMessage = { text: null, timestamp: 0 };

    this.isWaitingForConfirmation = false;
    this.messageBuffer = [];

    this.recognition = null;
    if ('webkitSpeechRecognition' in window) {
      this.recognition = new webkitSpeechRecognition();
      this.recognition.continuous = true;
      this.recognition.interimResults = false;
      this.recognition.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            this.addMessage('User', event.results[i][0].transcript);
          }
        }
      };
      this.recognition.onerror = (event) => {
        console.error('Speech recognition error', event.error);
      };
    }

    this.setupEventListeners();
  }

  setupEventListeners() {
    this.connectBtn.addEventListener('click', () => this.toggleConnection({ audio: true, video: true }));
    this.micBtn.addEventListener('click', () => this.toggleMic());
    this.cameraBtn.addEventListener('click', () => this.toggleCamera());

    this.sendBtn.addEventListener('click', () => this.sendMessage());
    this.messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.sendMessage();
      }
    });

    this.attachBtn.addEventListener('click', () => this.fileInput.click());

    this.fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        this.handleFileSelection(file);
      }
    });

    this.clearAttachmentBtn.addEventListener('click', () => this.clearAttachment());

    // Pause recognition while typing to prevent artifacts
    this.messageInput.addEventListener('focus', () => {
      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch (e) { console.log('Stop recognition on focus failed', e); }
      }
    });

    this.messageInput.addEventListener('blur', () => {
      if (this.isMicOn && this.recognition && !this.audioPlayer.activeSources) {
        try {
          this.recognition.start();
        } catch (e) { console.log('Start recognition on blur failed', e); }
      }
    });
  }

  async sendMessage() {
    if (this.isSending) return;

    const text = this.messageInput.value.trim();
    if (!text && !this.pendingAttachment) return; // Allow sending if attachment exists

    // Deduplication check: Ignore identical messages sent within 1000ms
    // Only check if NO attachment (attachments are harder to accidental double send via Enter)
    const now = Date.now();
    if (!this.pendingAttachment && this.lastUserMessage.text === text && (now - this.lastUserMessage.timestamp < 1000)) {
      console.log("Duplicate message prevented:", text);
      this.messageInput.value = ''; // Ensure it's cleared even if skipped
      return;
    }

    // Clear input immediately to prevent double sending
    this.messageInput.value = '';
    this.isSending = true;
    this.lastUserMessage = { text: text, timestamp: now };

    try {
      if (!this.isConnected) {
        await this.connect({ audio: true, video: true });

        // Wait for connection to be established
        let retries = 0;
        while (!this.isConnected && retries < 20) {
          await new Promise(r => setTimeout(r, 100));
          retries++;
        }

        if (!this.isConnected) {
          this.addMessage('System', 'Connection failed. Please try again.');
          this.messageInput.value = text; // Restore text
          this.lastUserMessage = { text: null, timestamp: 0 }; // Reset last message allows retry
          return;
        }
      }

      if (this.pendingAttachment) {
        // Send attachment first or with text? 
        // Live API expects realtime_input. We can send it before text.

        // Convert base64 to just data part if needed, but readAsDataURL includes prefix
        // We need to strip "data:image/xyz;base64,"
        const base64Data = this.pendingAttachment.data.split(',')[1];
        const mimeType = this.pendingAttachment.type;

        this.ws.send(JSON.stringify({
          image: {
            mime_type: mimeType,
            data: base64Data
          }
        }));

        this.addMessage('User', '[Image Uploaded]'); // Visual feedback
      }

      if (text) {
        this.addMessage('User', text);
        this.ws.send(JSON.stringify({ text: text }));
      }

      this.clearAttachment(); // Clear after sending
    } catch (e) {
      console.error("SendMessage error:", e);
      this.messageInput.value = text; // Restore text on error
      this.lastUserMessage = { text: null, timestamp: 0 }; // Reset last message allows retry
    } finally {
      this.isSending = false;
    }
  }

  async toggleConnection(config = { audio: true, video: true }) {
    if (this.isConnected) {
      this.disconnect();
    } else {
      await this.connect(config);
    }
  }

  async connect(config) {
    if (this.isConnecting) return; // Prevent multiple clicks
    this.isConnecting = true;

    try {
      this.updateStatus('Connecting...', 'connecting');

      // Initialize Audio Content
      this.audioPlayer = new AudioPlayer((isPlaying) => this.handlePlaybackStateChange(isPlaying));
      await this.audioPlayer.initialize();

      // Connect WebSocket
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

      this.ws.onopen = () => {
        this.isConnected = true;
        this.isConnecting = false;
        this.connectBtn.innerText = 'stop';
        this.connectBtn.style.background = '#ea4335';
        this.updateStatus('Connected', 'connected');
        this.startMedia(config);
      };

      this.ws.onclose = () => {
        this.disconnect();
      };

      this.ws.onmessage = (event) => this.handleMessage(event);

    } catch (error) {
      console.error('Connection failed:', error);
      this.updateStatus('Connection Failed', 'disconnected');
      this.isConnecting = false;
    }
  }

  disconnect() {
    this.isConnected = false;
    this.isMicOn = false;
    this.isCameraOn = false;
    this.isAgentSpeaking = false;

    this.connectBtn.innerText = 'play_arrow';
    this.connectBtn.style.background = '#34a853';
    this.updateStatus('Disconnected', 'disconnected');

    // Reset buttons to off state
    this.updateButtonState(this.micBtn, false, 'mic', 'mic_off');
    this.updateButtonState(this.cameraBtn, false, 'videocam', 'videocam_off');

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.stopMedia();
  }

  async startMedia(config) {
    try {
      // Get user media (mic + camera)
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: true
        },
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        }
      });

      this.video.srcObject = this.stream;

      // Initialize Audio Recorder
      this.audioRecorder = new AudioRecorder(this.stream, (data) => {
        // Only send audio if connected and mic is on
        if (this.isConnected && this.ws && this.isMicOn) {
          this.sendAudioChunk(data);
        }
      });
      await this.audioRecorder.initialize();

      // Start sending video frames
      this.startVideoLoop();

      // Enable buttons based on config
      this.isMicOn = config.audio;
      this.isCameraOn = config.video;
      this.updateButtonState(this.micBtn, this.isMicOn, 'mic', 'mic_off');
      this.updateButtonState(this.cameraBtn, this.isCameraOn, 'videocam', 'videocam_off');

      if (this.stream) {
        this.stream.getVideoTracks().forEach(track => track.enabled = this.isCameraOn);
      }

      if (this.isMicOn && this.recognition) {
        try {
          this.recognition.start();
        } catch (e) {
          console.error("Failed to start recognition:", e);
        }
      }

    } catch (error) {
      console.error('Error accessing media devices:', error);
      this.addMessage('System', 'Error accessing camera/microphone. Please ensure permissions are granted.');
    }
  }

  stopMedia() {
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    }
    if (this.audioRecorder) {
      this.audioRecorder.close();
      this.audioRecorder = null;
    }
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch (e) {
        console.error("Failed to stop recognition:", e);
      }
    }
    this.video.srcObject = null;
  }

  async toggleMic() {
    if (!this.isConnected) {
      await this.toggleConnection({ audio: true, video: false });
      return;
    }
    this.isMicOn = !this.isMicOn;
    this.updateButtonState(this.micBtn, this.isMicOn, 'mic', 'mic_off');

    if (this.recognition) {
      try {
        if (this.isMicOn) {
          this.recognition.start();
        } else {
          this.recognition.stop();
        }
      } catch (e) {
        console.error("Failed to toggle recognition:", e);
      }
    }
  }

  async toggleCamera() {
    if (!this.isConnected) {
      await this.toggleConnection({ audio: false, video: true });
      return;
    }
    this.isCameraOn = !this.isCameraOn;
    this.updateButtonState(this.cameraBtn, this.isCameraOn, 'videocam', 'videocam_off');
    if (this.stream) {
      this.stream.getVideoTracks().forEach(track => track.enabled = this.isCameraOn);
    }
  }

  handlePlaybackStateChange(isPlaying) {
    this.isAgentSpeaking = isPlaying;

    if (isPlaying) {
      this.updateStatus('Agent Speaking', 'agent-speaking');
      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch (e) {
          console.error("Failed to stop recognition:", e);
        }
      }
    } else {
      this.updateStatus('Connected', 'connected');
      if (this.recognition && this.isMicOn) {
        try {
          this.recognition.start();
        } catch (e) {
          console.error("Failed to start recognition:", e);
        }
      }
    }
  }

  updateButtonState(btn, isOn, onIcon, offIcon) {
    btn.innerText = isOn ? onIcon : offIcon;
    if (isOn) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  }

  sendAudioChunk(data) {
    // Data is Int16Array or Float32Array?
    // AudioRecorder should give us base64 encoded string or raw bytes?
    // Let's assume AudioRecorder gives us base64 string for simplicity here, 
    // OR we handle it here.

    // Wait, app.py expects:
    // { "realtime_input": { "media_chunks": [{ "mime_type": "audio/pcm;rate=16000", "data": "BASE64" }] } }

    this.ws.send(JSON.stringify({
      realtime_input: {
        media_chunks: [{
          mime_type: "audio/pcm;rate=16000",
          data: data // data must be base64 encoded
        }]
      }
    }));
  }

  startVideoLoop() {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    const sendFrame = () => {
      if (!this.isConnected || !this.isCameraOn) {
        if (this.isConnected) requestAnimationFrame(sendFrame);
        return;
      }

      if (this.video.videoWidth > 0) {
        canvas.width = this.video.videoWidth;
        canvas.height = this.video.videoHeight;
        ctx.drawImage(this.video, 0, 0);

        // Compress to JPEG
        const base64Data = canvas.toDataURL('image/jpeg', 0.6).split(',')[1];

        this.ws.send(JSON.stringify({
          realtime_input: {
            media_chunks: [{
              mime_type: "image/jpeg",
              data: base64Data
            }]
          }
        }));
      }

      // Limit FPS to ~2FPS to save bandwidth/quota
      setTimeout(() => requestAnimationFrame(sendFrame), 500);
    };

    sendFrame();
  }

  handleMessage(event) {
    const data = JSON.parse(event.data);
    this.hideThinking();

    if (this.isWaitingForConfirmation) {
      this.messageBuffer.push(data);
      return;
    }

    this.processMessage(data);
  }

  processMessage(data) {
    if (data.audio) {
      this.audioPlayer.play(data.audio.data);
    }

    if (data.text) {
      const bboxRegex = /\\[(\\d+),\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)\\]/g;
      let match;
      let drawn = false;
      while ((match = bboxRegex.exec(data.text)) !== null) {
        this.drawBoundingBox(match[1], match[2], match[3], match[4]);
        drawn = true;
      }
      this.addMessage('Agent', data.text);
    }

    if (data.widget) {
      if (data.widget === 'bounding_box') {
        this.drawBoundingBox(data.coordinates[0], data.coordinates[1], data.coordinates[2], data.coordinates[3]);
      } else if (data.widget === 'return_item') {
        const itemName = data.item_name || 'Medicine';
        this.renderReturnWidget(itemName);
      } else if (data.widget === 'return_label') {
        const itemName = data.item_name || 'Medicine';
        this.renderReturnLabelWidget(itemName);
      } else if (data.widget === 'scan_barcode') {
        this.playScanAnimation();
      } else if (data.widget === 'medication_item') {
        const medicationName = data.medication_name || 'Insulin';
        this.renderMedicationWidget(medicationName);
        this.isWaitingForConfirmation = true;
      } else if (data.widget === 'route_map') {
        this.renderRouteWidget();
      }
    }
  }

  flushMessageBuffer() {
    this.isWaitingForConfirmation = false;
    const buffer = this.messageBuffer;
    this.messageBuffer = [];
    
    for (let i = 0; i < buffer.length; i++) {
        this.processMessage(buffer[i]);
        if (this.isWaitingForConfirmation) {
            // Another widget triggered waiting, return the rest to the buffer
            this.messageBuffer = buffer.slice(i + 1);
            break;
        }
    }
  }

  renderRouteWidget() {
    const div = document.createElement('div');
    div.className = 'message agent';

    // Mockup of a Map Widget interface using the uploaded map image
    div.innerHTML = `
      <div class="widget-return" style="margin-top: 1rem; border: 2px solid var(--primary-color); display: flex; flex-direction: column;">
        <div class="item-details" style="align-items: center; justify-content: center; width: 100%; border-bottom: 1px solid #e0e0e0; padding-bottom: 1rem;">
          <div style="width: 100%; position: relative;">
            <img src="/static/map.png" alt="Delivery Route Map" style="width: 100%; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
            <div style="position: absolute; bottom: 12px; left: 12px; background: rgba(0,0,0,0.7); color: white; padding: 6px 12px; border-radius: 6px; font-weight: bold; font-size: 0.9rem;">
              Distance: 2 miles
            </div>
          </div>
        </div>
        <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 1rem;">
            <button class="btn-confirm" id="btnRoutePrint" style="flex: 1; font-size: 0.9rem; padding: 0.75rem;"><span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">print</span> Print</button>
            <button class="btn-confirm" id="btnRouteMobile" style="flex: 1; font-size: 0.9rem; padding: 0.75rem;"><span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">send_to_mobile</span> To Mobile</button>
            <button class="btn-cancel" id="btnRouteCancel" style="flex: 1; font-size: 0.9rem; padding: 0.75rem; background: #ea4335; color: white; border: none; border-radius: 8px; cursor: pointer;"><span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">cancel</span> Cancel</button>
        </div>
      </div>
    `;

    this.chatMessages.appendChild(div);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;

    const btnPrint = div.querySelector('#btnRoutePrint');
    const btnMobile = div.querySelector('#btnRouteMobile');
    const btnCancel = div.querySelector('#btnRouteCancel');

    btnPrint.addEventListener('click', () => {
      btnPrint.disabled = true;
      btnPrint.innerHTML = '<span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">check</span> Printed';
      btnPrint.style.background = '#34a853';
      this.messageInput.value = "I have printed the route.";
      this.sendMessage();
    });

    btnMobile.addEventListener('click', () => {
      btnMobile.disabled = true;
      btnMobile.innerHTML = '<span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">check</span> Sent';
      btnMobile.style.background = '#34a853';
      this.messageInput.value = "I have sent the route to my mobile device.";
      this.sendMessage();
    });

    btnCancel.addEventListener('click', () => {
      btnCancel.disabled = true;
      btnCancel.innerHTML = '<span class="material-icons" style="vertical-align: middle; font-size: 1.1rem; margin-right: 4px;">close</span> Canceled';
      btnCancel.style.background = '#9e9e9e';
      this.messageInput.value = "I have canceled the route.";
      this.sendMessage();
    });
  }

  playScanAnimation() {
    const scannerLine = document.getElementById('scannerLine');
    if (scannerLine) {
      // Remove class if it exists to reset the animation
      scannerLine.classList.remove('scanning');
      // Trigger reflow to restart animation
      void scannerLine.offsetWidth;
      scannerLine.classList.add('scanning');
    }
  }

  renderMedicationWidget(medicationName) {
    const div = document.createElement('div');
    div.className = 'message agent';

    // Set picture based on name. Assuming images are named insulin.png or creon.png
    let imgSrc = `/static/${medicationName.toLowerCase().replace(/\\s+/g, '_')}.png`;

    div.innerHTML = `
      Please confirm you've added the medication to the package:
      <div class="widget-return" style="margin-top: 1rem; border: 2px solid var(--primary-color);">
        <div class="item-details" style="align-items: flex-start;">
          <div class="item-image" style="width: 120px; height: 120px; background: white; border: 1px solid #e0e0e0;">
            <img src="${imgSrc}" alt="${medicationName}" style="width: 100%; height: 100%; object-fit: contain; padding: 0.5rem;" onerror="this.src='/static/medicine.png'" />
          </div>
          <div class="item-info">
            <h4 style="font-size: 1.25rem;">${medicationName}</h4>
            <div class="price" style="font-size: 1.15rem; margin-top: 0.5rem;">$99.00</div>
          </div>
        </div>
        <button class="btn-confirm" id="btnAddMedication_${medicationName.replace(/\\s+/g, '')}" style="font-size: 1rem; padding: 1rem; margin-top: 0.5rem;">Confirm adding</button>
      </div>
    `;

    this.chatMessages.appendChild(div);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;

    const addBtn = div.querySelector(`#btnAddMedication_${medicationName.replace(/\\s+/g, '')}`);
    addBtn.addEventListener('click', () => {
      addBtn.disabled = true;
      addBtn.innerHTML = '<span class="material-icons" style="vertical-align: middle; font-size: 1.25rem; margin-right: 0.25rem;">check_circle</span> Added to Package';
      addBtn.style.background = '#34a853';

      this.messageInput.value = `I've added ${medicationName} to the package.`;
      


      this.sendMessage();

      this.flushMessageBuffer();
    });
  }

  renderReturnWidget(itemName) {
    const div = document.createElement('div');
    div.className = 'message agent';

    // Format today's date dynamically (e.g., "Oct 12, 2025")
    const today = new Date();
    const formattedDate = today.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    // We add the widget directly inside an agent message bubble for consistency
    div.innerHTML = `
      Here are the details for your return:
      <div class="widget-return">
        <div class="item-details">
          <div class="item-image">
            <img src="/static/medicine.png" alt="${itemName}" style="max-width: 100%; max-height: 100%; object-fit: contain;" />
          </div>
          <div class="item-info">
            <h4>${itemName}</h4>
            <p>Order #7829-10</p>
            <p>Purchase Date: ${formattedDate}</p>
            <div class="price">$20.00</div>
          </div>
        </div>
        <button class="btn-confirm" id="btnConfirmReturn">Confirm Return</button>
      </div>
    `;

    this.chatMessages.appendChild(div);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;

    // Attach event listener to the newly created button
    const confirmBtn = div.querySelector('#btnConfirmReturn');
    confirmBtn.addEventListener('click', () => {
      confirmBtn.disabled = true;
      confirmBtn.innerText = 'Return Confirmed';
      confirmBtn.style.background = '#34a853'; // Green success color

      this.messageInput.value = "Confirm return";
      this.sendMessage();
    });
  }

  renderReturnLabelWidget(itemName) {
    const div = document.createElement('div');
    div.className = 'message agent';

    const trackingNumber = '1Z9999999999999999';

    div.innerHTML = `
      Here is your return shipping label for the ${itemName}:
      <div class="widget-return-label">
        <div class="label-header">
          <span>PRIORITY MAIL</span>
          <span>US POSTAGE REQUIRED</span>
        </div>
        
        <div class="addresses">
          <div class="address-block">
            <h5>From</h5>
            <p>JOHN DOE<br>123 MAIN ST<br>ANYTOWN, NY 12345</p>
          </div>
          <div class="address-block">
            <h5>To</h5>
            <p>RETURNS DEPARTMENT<br>456 WAREHOUSE BLVD<br>LOGISTICS CITY, PA 54321</p>
          </div>
        </div>

        <div class="barcode-container">
          <div class="barcode" style="font-family: 'Libre Barcode 39 Text', monospace;">*${trackingNumber}*</div>
          <div class="tracking-number">TRACKING #: ${trackingNumber}</div>
        </div>

        <button class="btn-download" id="btnDownloadLabel">
          <span class="material-icons">download</span> Download Label
        </button>
      </div>
    `;

    this.chatMessages.appendChild(div);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;

    // Attach event listener to the download button
    const downloadBtn = div.querySelector('#btnDownloadLabel');
    downloadBtn.addEventListener('click', () => {
      // Simulate download process
      downloadBtn.innerHTML = '<span class="material-icons">check</span> Downloaded';
      downloadBtn.classList.add('downloaded');

      // Optionally notify the agent that the label was downloaded
      this.messageInput.value = "I've downloaded the label";
      this.sendMessage();
    });
  }

  addMessage(sender, text) {
    this.hideThinking();
    const div = document.createElement('div');
    div.className = `message ${sender.toLowerCase()}`;
    div.innerText = text;
    this.chatMessages.appendChild(div);
    if (sender === 'User') {
      this.showThinking();
    }
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  showThinking() {
    if (this.thinkingDiv) return;
    this.thinkingDiv = document.createElement('div');
    this.thinkingDiv.className = 'message agent';
    this.thinkingDiv.id = 'thinking-indicator';

    // Override message defaults to fill the horizontal space
    this.thinkingDiv.style.maxWidth = '100%';
    this.thinkingDiv.style.width = '100%';
    this.thinkingDiv.style.boxSizing = 'border-box';
    this.thinkingDiv.style.margin = '8px 0';

    this.thinkingDiv.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: center; gap: 12px; padding: 16px 0; width: 100%;">
        <span style="width: 16px; height: 16px; background-color: #1a73e8; border-radius: 50%; animation: bounce 1.4s infinite ease-in-out both; animation-delay: -0.32s;"></span>
        <span style="width: 16px; height: 16px; background-color: #1a73e8; border-radius: 50%; animation: bounce 1.4s infinite ease-in-out both; animation-delay: -0.16s;"></span>
        <span style="width: 16px; height: 16px; background-color: #1a73e8; border-radius: 50%; animation: bounce 1.4s infinite ease-in-out both;"></span>
      </div>
      <style>
        @keyframes bounce {
          0%, 80%, 100% { transform: scale(0); }
          40% { transform: scale(1.2); }
        }
      </style>
    `;

    this.chatMessages.appendChild(this.thinkingDiv);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  hideThinking() {
    if (this.thinkingDiv && this.thinkingDiv.parentNode) {
      this.thinkingDiv.parentNode.removeChild(this.thinkingDiv);
      this.thinkingDiv = null;
    }
  }

  drawBoundingBox(yminStr, xminStr, ymaxStr, xmaxStr) {
    if (!this.boundingBoxCanvas || !this.video) return;
    const ctx = this.boundingBoxCanvas.getContext('2d');

    // Only set width/height if it changes, to avoid implicit clear
    if (this.boundingBoxCanvas.width !== this.video.videoWidth || this.boundingBoxCanvas.height !== this.video.videoHeight) {
      this.boundingBoxCanvas.width = this.video.videoWidth;
      this.boundingBoxCanvas.height = this.video.videoHeight;
    }

    const now = Date.now();
    if (!this.lastDrawTime || now - this.lastDrawTime > 500) {
      ctx.clearRect(0, 0, this.boundingBoxCanvas.width, this.boundingBoxCanvas.height);
      this.lastDrawTime = now;
    }

    const ymin = (parseFloat(yminStr) / 1000) * this.video.videoHeight;
    const rawXmin = (parseFloat(xminStr) / 1000) * this.video.videoWidth;
    const ymax = (parseFloat(ymaxStr) / 1000) * this.video.videoHeight;
    const rawXmax = (parseFloat(xmaxStr) / 1000) * this.video.videoWidth;

    // Reverse the X coordinates to account for the mirrored view
    const xmin = this.video.videoWidth - rawXmax;
    const xmax = this.video.videoWidth - rawXmin;

    ctx.beginPath();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = '#ff6d00'; // vibrant orange
    ctx.lineWidth = 6;
    ctx.rect(xmin, ymin, xmax - xmin, ymax - ymin);
    ctx.stroke();

    // hide it after 3 seconds automatically
    if (this.bboxTimeout) clearTimeout(this.bboxTimeout);
    this.bboxTimeout = setTimeout(() => {
      ctx.clearRect(0, 0, this.boundingBoxCanvas.width, this.boundingBoxCanvas.height);
    }, 4000);
  }

  handleFileSelection(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      this.pendingAttachment = {
        name: file.name,
        type: file.type,
        data: e.target.result // Base64 Data URL
      };

      this.previewImg.src = e.target.result;
      this.attachmentPreview.style.display = 'flex';
      this.messageInput.focus();
    };
    reader.readAsDataURL(file);
  }

  clearAttachment() {
    this.pendingAttachment = null;
    this.fileInput.value = '';
    this.previewImg.src = '';
    this.attachmentPreview.style.display = 'none';
  }

  updateStatus(text, className) {
    this.statusBadge.innerText = text;
    this.statusBadge.className = `status-badge ${className}`;
  }
}

window.addEventListener('load', () => {
  new App();
});
