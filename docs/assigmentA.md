# Scenario A: The Unified Service Scheduler

**Domain:** Ownership

**Task:** Build an Appointment Scheduler application to replace manual booking systems.

## Core Requirements

### 1. Resource-Constrained Booking
Allow a user to request a service appointment for:
- A specific vehicle
- A service type
- A dealership
- A desired time

### 2. Real-Time Availability Check
Before confirming an appointment, verify the availability of:
- A Service Bay
- A qualified Technician

Both resources must be available for the entire service duration.

### 3. Confirmed Appointment Record
Upon successful booking, create a persistent Appointment record that associates:
- Customer
- Vehicle
- Technician
- Service Bay

---

# Challenge Structure

## Part 1: System Design

Produce a System Design Document outlining your architectural plan.

The document should include:

- Architecture diagram
- Brief description of each component's role
- Explanation of data flow
- List of chosen technologies with justification
- Observability strategy (logging, metrics, tracing)
- Description of how GenAI was used during the design phase

---

## Part 2: Service Implementation

Choose **one service layer** to implement fully:

- Backend (mock/stub frontend)
- Frontend (mock/stub backend)

Your implementation must satisfy the acceptance criteria of the chosen scenario.

### Backend Option

Implement:

- RESTful API
- Persistent database

Mock or stub the client-side layer using one of:

- Test harness
- cURL examples
- OpenAPI specification

### Frontend Option

Implement:

- Web application demonstrating the complete user experience

Mock the backend using:

- Static data
- Mock API library
- Local JSON server

### Build for the Future

Your design and implementation should consider:

- Scalability
- Performance
- Reliability
- Maintainability
- Observability

---

# Deliverables

## 1. System Design Document

Provide your architectural plan.

---

## 2. Working Code

Submit a Git repository containing the implementation.

Include:

### README.md

- Build instructions
- Run instructions
- Test instructions

### AI Collaboration Narrative

Describe:

- High-level AI guidance strategy
- Verification process
- Refinement process
- How code quality was ensured

### Test Suite

Provide automated tests validating the core business logic.

---

## 3. Video Submission (5–10 minutes)

Cover the following topics:

- Brief introduction of yourself
- Overview of the chosen scenario
- Walkthrough of system design
- Implementation highlights
- AI collaboration story (1–2 minutes)
- Application demonstration
- Lessons learned
- Challenges faced

---

# Evaluation Framework

Submissions will be evaluated across four dimensions:

## 1. Problem Solving & System Design

- Clarity of architecture
- Design decisions
- Future scalability considerations

## 2. Technical Execution

- Code quality
- Correctness
- Testing strategy

## 3. AI Engineering & Verification

- AI guidance strategy
- Validation approach
- Debugging process
- Ownership of the final solution

## 4. Communication & Presentation

- Documentation quality
- Presentation quality
- Clarity of explanation
